// Runs each program in a process that can't do anything but compute, read its standard input and write its
// output. `jail_next` is the server: it takes requests until its standard input ends.
//
// A request is a line: PROGRAM OUT [IN]. These are paths without spaces: the packed program, where what it
// says goes, and where the host's answers come from (/dev/null if it's left out). OUT and IN can be named
// pipes, or `-`: then the process says what it says on the server's own standard output, or hears on its
// standard input, and the server takes no other request until it has ended. A host that gives `-` as IN writes
// nothing more until the process has said something. What's said is "CODE SIZE\n" and the text, and an answer
// is "SIZE\n" and the text. When the process has ended, a line comes from standard output: "OUT exit N" or
// "OUT signal N".
//
// Linux only, on x86-64 and arm64.
#define _GNU_SOURCE
#include "jail.h"
#include <errno.h>
#include <malloc.h>
#include <fcntl.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <poll.h>
#include <signal.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#if defined(__x86_64__)
#define ARCH AUDIT_ARCH_X86_64
#elif defined(__aarch64__)
#define ARCH AUDIT_ARCH_AARCH64
#else
#error "the filter knows x86-64 and arm64"
#endif

struct jail_limits jail_limits = {1, 25, 1100000000, 1048576, 100000, 0};

int jail_inside = 0;

enum { MOST = 64, LINE = 8192, BIGGEST = 64 << 20 };
static struct { pid_t pid; char out[LINE]; int holds; } job[MOST];  // `holds`: it has the server's standard input.
static uint8_t *held;   // What jail_read gives: the program, then the answers.
static size_t held_size;

// When the parts of a request ended, for `times`: the server took it, the process began, it had read the program,
// it was locked in, the program was checked. In the process, `named` is where it writes.
enum { TAKEN, BEGUN, READ, LOCKED, CHECKED, MARKS };
static struct timespec marks[MARKS];
static char named[LINE];
static void mark(int at) { if (jail_limits.times) clock_gettime(CLOCK_MONOTONIC, &marks[at]); }
static double since(int from, const struct timespec *to) { return (to->tv_sec - marks[from].tv_sec) * 1e3 + (to->tv_nsec - marks[from].tv_nsec) / 1e6; }

static void fail(const char *what) { fprintf(stderr, "jail: %s: %s\n", what, strerror(errno)); _exit(70); }

static void say_all(const void *from, size_t n) {
  for (const char *p = from; n;) {
    ssize_t k = write(1, p, n);
    if (k < 0 && errno == EINTR) continue;
    if (k <= 0) _exit(71);
    p += k; n -= k;
  }
}

static void hear_all(uint8_t *to, size_t n) {
  while (n) {
    ssize_t k = read(0, to, n);
    if (k < 0 && errno == EINTR) continue;
    if (k <= 0) _exit(72);
    to += k; n -= k;
  }
}

#define RULE(code, k, yes, no) {(code), (yes), (no), (k)}
#define END(action) RULE(BPF_RET | BPF_K, action, 0, 0)
#define LOAD(field) RULE(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, field), 0, 0)
#define ALLOW(call) RULE(BPF_JMP | BPF_JEQ | BPF_K, SYS_##call, 0, 1), END(SECCOMP_RET_ALLOW)

// From here on, any call to the kernel but these ends the process.
static void lock_in(void) {
  struct rlimit none = {0, 0}, bytes = {jail_limits.bytes, jail_limits.bytes}, 
      time = {jail_limits.seconds, jail_limits.seconds + 1};  // A second between SIGXCPU and SIGKILL, to tell it from other ends.
  if (setrlimit(RLIMIT_CORE, &none) || setrlimit(RLIMIT_AS, &bytes) || setrlimit(RLIMIT_CPU, &time)) fail("limits");
  alarm(jail_limits.seconds + 5);  // For one that waits: it can't put it off, as that's a call to the kernel.
  struct sock_filter rules[] = {
      LOAD(arch), RULE(BPF_JMP | BPF_JEQ | BPF_K, ARCH, 1, 0), END(SECCOMP_RET_KILL_PROCESS),
      LOAD(nr),
      // Memory, but none that can be executed.
      RULE(BPF_JMP | BPF_JEQ | BPF_K, SYS_mmap, 0, 4), LOAD(args[2]),
      RULE(BPF_JMP | BPF_JSET | BPF_K, 4 /* PROT_EXEC */, 0, 1), END(SECCOMP_RET_KILL_PROCESS), END(SECCOMP_RET_ALLOW),
      ALLOW(brk), ALLOW(munmap), ALLOW(mremap), ALLOW(madvise), ALLOW(futex),
      // It reads only its input, and writes only its output and standard error. Standard error is the server's,
      // and may be a terminal or a file that can be read too.
      RULE(BPF_JMP | BPF_JEQ | BPF_K, SYS_read, 0, 4), LOAD(args[0]),
      RULE(BPF_JMP | BPF_JEQ | BPF_K, 0, 0, 1), END(SECCOMP_RET_ALLOW), END(SECCOMP_RET_KILL_PROCESS),
      RULE(BPF_JMP | BPF_JEQ | BPF_K, SYS_write, 0, 5), LOAD(args[0]),
      RULE(BPF_JMP | BPF_JEQ | BPF_K, 1, 1, 0), RULE(BPF_JMP | BPF_JEQ | BPF_K, 2, 0, 1),
      END(SECCOMP_RET_ALLOW), END(SECCOMP_RET_KILL_PROCESS),
      ALLOW(rt_sigprocmask), ALLOW(rt_sigreturn), ALLOW(sigaltstack), ALLOW(clock_gettime), ALLOW(exit), ALLOW(exit_group),
      END(SECCOMP_RET_KILL_PROCESS)};
  struct sock_fprog filter = {sizeof rules / sizeof *rules, rules};
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) || prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &filter)) fail("seccomp");
}

static void move_to(const char *path, int how, int to) {
  int fd = open(path, how, 0600);
  if (fd < 0 || dup2(fd, to) < 0) fail(path);
  if (fd != to) close(fd);
}

// In the new process: takes its files, and gives up everything else.
static void settle(char *program, char *out, char *in, pid_t parent) {
  signal(SIGCHLD, SIG_DFL);
  if (prctl(PR_SET_PDEATHSIG, SIGKILL) || getppid() != parent) _exit(73);
  int fd = open(program, O_RDONLY);
  off_t size = fd < 0 ? -1 : lseek(fd, 0, SEEK_END);
  if (size < 0 || size > BIGGEST || !(held = malloc(size + 1))) fail(program);
  for (held_size = 0; held_size < (size_t)size;) {
    ssize_t k = pread(fd, held + held_size, size - held_size, held_size);
    if (k <= 0) fail(program);
    held_size += k;
  }
  mark(READ);
  snprintf(named, sizeof named, "%s", out);
  // `-` keeps the server's own: its standard output, or its input, which is the host's pipe.
  if (strcmp(out, "-")) move_to(out, O_WRONLY | O_CREAT | O_TRUNC, 1);
  if (strcmp(in, "-")) move_to(in, O_RDONLY, 0);
  if (syscall(SYS_close_range, 3, ~0U, 0)) for (int k = 3; k < 1024; k++) close(k);
  lock_in();
  mark(LOCKED);
}

static void on_child(int s) { (void)s; }

static int collect(void) {
  int status, live = 0;
  for (pid_t p; (p = waitpid(-1, &status, WNOHANG)) > 0;)
    for (int i = 0; i < MOST; i++)
      if (job[i].pid == p) {
        printf("%s %s %d\n", job[i].out, WIFSIGNALED(status) ? "signal" : "exit", WIFSIGNALED(status) ? WTERMSIG(status) : WEXITSTATUS(status));
        fflush(stdout);
        job[i].pid = 0;
      }
  for (int i = 0; i < MOST; i++) live += job[i].pid != 0;
  return live;
}

// Whether a process has the server's standard input, so that the server takes no request.
static int held_in(void) {
  for (int i = 0; i < MOST; i++) if (job[i].pid && job[i].holds) return 1;
  return 0;
}

// Returns in a new process for each program, with the size of what jail_read gives.
uint64_t jail_next(void) {
  static char text[LINE];
  size_t n = 0;
  int ended = 0, jobs = jail_limits.jobs < 1 ? 1 : jail_limits.jobs > MOST ? MOST : jail_limits.jobs;
  pid_t me = getpid();
  // What checking the base freed goes back to the system, so that the server, and each process forked from it, holds
  // only what it still uses.
  malloc_trim(0);
  // The end of a process has to interrupt the wait for a line, and nothing else.
  struct sigaction act = {.sa_handler = on_child};
  sigset_t child, usual;
  sigemptyset(&child); sigaddset(&child, SIGCHLD);
  sigprocmask(SIG_BLOCK, &child, &usual); sigdelset(&usual, SIGCHLD);
  sigaction(SIGCHLD, &act, NULL);
  puts("ready"); fflush(stdout);
  for (;;) {
    int live = collect(), holding = held_in();
    char *end = memchr(text, '\n', n);
    if (end && live < jobs && !holding) {
      char program[LINE], out[LINE], in[LINE] = "/dev/null";
      *end = 0;
      int parts = sscanf(text, "%8191s %8191s %8191s", program, out, in);
      memmove(text, end + 1, n -= end + 1 - text);
      if (parts < 2) { fprintf(stderr, "jail: a request is PROGRAM OUT [IN]\n"); continue; }
      int i = 0;
      while (job[i].pid) i++;
      mark(TAKEN);
      pid_t p = fork();
      if (p == 0) { mark(BEGUN); sigprocmask(SIG_SETMASK, &usual, NULL); settle(program, out, in, me); jail_inside = 1; return held_size; }
      if (p < 0) { printf("%s exit 70\n", out); fflush(stdout); continue; }
      job[i].pid = p;
      job[i].holds = !strcmp(in, "-");
      strcpy(job[i].out, out);
      continue;
    }
    if (ended && !end) { if (!live) exit(0); }
    else if (n == sizeof text && !end) { fprintf(stderr, "jail: a request is too long\n"); exit(70); }
    struct pollfd in = {ended || end || holding ? -1 : 0, POLLIN, 0};
    if (ppoll(&in, 1, NULL, &usual) > 0) {
      // A byte at a time, so that nothing after a request's line is taken from a process that hears on this input.
      ssize_t k = read(0, text + n, 1);
      if (k > 0) n += k; else if (k == 0 || errno != EINTR) ended = 1;
    }
  }
}

// Waits for the host's answer, and returns its size.
uint64_t jail_hear(void) {
  uint64_t size = 0;
  for (uint8_t c;;) {
    hear_all(&c, 1);
    if (c == '\n') break;
    if (c < '0' || c > '9' || (size = size * 10 + c - '0') > BIGGEST) _exit(72);
  }
  free(held);
  if (!(held = malloc(size + 1))) _exit(74);
  hear_all(held, held_size = size);
  return size;
}

uint64_t jail_source(void) { return jail_limits.source; }
uint64_t jail_tokens(void) { return jail_limits.tokens; }

void jail_read(uint8_t *out, size_t n) { memcpy(out, held, n < held_size ? n : held_size); }

// The program is checked: the rest is running it.
// The program is checked: the rest is running it. What checking freed goes back to the system, as a process with turns
// keeps going for a long time.
void jail_checked(void) { malloc_trim(0); mark(CHECKED); }

void jail_say(uint32_t code, const char *text, size_t n) {
  char head[32];
  // An answer ends the process, but for a question (3) or a call (5). Its time includes waiting for answers.
  if (jail_limits.times && jail_inside && code != 3 && code != 5) {
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    char line[LINE + 160];
    int k = snprintf(line, sizeof line, "inblood times %s: fork %.1f read %.1f jail %.1f check %.1f run %.1f ms\n", named,
                     since(TAKEN, &marks[BEGUN]), since(BEGUN, &marks[READ]), since(READ, &marks[LOCKED]),
                     since(LOCKED, marks[CHECKED].tv_sec ? &marks[CHECKED] : &now), marks[CHECKED].tv_sec ? since(CHECKED, &now) : 0.0);
    if (k > 0 && write(2, line, k < (int)sizeof line ? k : (int)sizeof line - 1) < 0) {}
  }
  say_all(head, snprintf(head, sizeof head, "%u %zu\n", code, n));
  say_all(text, n);
}
