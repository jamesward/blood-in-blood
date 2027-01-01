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
// Or the server relays: a request `PROGRAM @NAME [SECONDS]` (NAME letters, digits, `-` and `_`) gives the process
// pipes of the server's, which it passes on, so that many such processes and requests of the other kinds share one
// server. What the process says comes on standard output as "@NAME SIZE\n" and SIZE of its bytes, as many such as it
// takes, and the host sends it bytes with "@NAME SIZE\n" and SIZE bytes on standard input. Its end is
// "@NAME exit N" or "@NAME signal N", after all that it said, and "@NAME end" from the host closes its input. It
// lasts SECONDS, or the server's, and doesn't count among the JOBS that run at once.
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
#include <sys/mman.h>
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
// `holds`: it has the server's standard input. `from` and `to`: the server's ends of a relayed process's pipes, or -1.
static struct { pid_t pid; char out[LINE]; int holds, from, to; } job[MOST];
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

// In the new process: takes its files, and gives up everything else. A relayed one's are `from`, its input, and `to`.
static void settle(char *program, char *out, char *in, pid_t parent, int from, int to) {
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
  if (from >= 0) {
    if (dup2(from, 0) < 0 || dup2(to, 1) < 0) fail("pipes");
  } else {
    // `-` keeps the server's own: its standard output, or its input, which is the host's pipe.
    if (strcmp(out, "-")) move_to(out, O_WRONLY | O_CREAT | O_TRUNC, 1);
    if (strcmp(in, "-")) move_to(in, O_RDONLY, 0);
  }
  if (syscall(SYS_close_range, 3, ~0U, 0)) for (int k = 3; k < 1024; k++) close(k);
  lock_in();
  mark(LOCKED);
}

static void on_child(int s) { (void)s; }

static void emit(const void *from, size_t n) {
  for (const char *p = from; n;) {
    ssize_t k = write(1, p, n);
    if (k < 0 && errno == EINTR) continue;
    if (k <= 0) exit(71);
    p += k; n -= k;
  }
}

// Passes on what a relayed process said, once: false at its end.
static int relay_out(int i) {
  static char chunk[65536];
  ssize_t k = read(job[i].from, chunk, sizeof chunk);
  if (k < 0 && (errno == EINTR || errno == EAGAIN)) return 1;
  if (k <= 0) return 0;
  char head[LINE + 32];
  emit(head, snprintf(head, sizeof head, "%s %zd\n", job[i].out, k));
  emit(chunk, k);
  return 1;
}

static void close_relay(int i) {
  if (job[i].from >= 0) close(job[i].from);
  if (job[i].to >= 0) close(job[i].to);
  job[i].from = job[i].to = -1;
}

// Says how each process that ended did, after all that a relayed one said, and how many of the others still run.
static int collect(void) {
  int status, live = 0;
  for (pid_t p; (p = waitpid(-1, &status, WNOHANG)) > 0;)
    for (int i = 0; i < MOST; i++)
      if (job[i].pid == p) {
        if (job[i].from >= 0) { while (relay_out(i)) {} close_relay(i); }
        char line[LINE + 32];
        emit(line, snprintf(line, sizeof line, "%s %s %d\n", job[i].out, WIFSIGNALED(status) ? "signal" : "exit", WIFSIGNALED(status) ? WTERMSIG(status) : WEXITSTATUS(status)));
        job[i].pid = 0;
      }
  for (int i = 0; i < MOST; i++) live += job[i].pid != 0 && job[i].out[0] != '@';
  return live;
}

// Whether `name` can follow `@`.
static int relay_name(const char *name) {
  if (!*name) return 0;
  for (const char *c = name; *c; c++)
    if (!((*c >= 'a' && *c <= 'z') || (*c >= 'A' && *c <= 'Z') || (*c >= '0' && *c <= '9') || *c == '-' || *c == '_')) return 0;
  return 1;
}

static int job_named(const char *out) {
  for (int i = 0; i < MOST; i++) if (job[i].pid && !strcmp(job[i].out, out)) return i;
  return -1;
}

// Whether a process has the server's standard input, so that the server takes no request.
static int held_in(void) {
  for (int i = 0; i < MOST; i++) if (job[i].pid && job[i].holds) return 1;
  return 0;
}

static struct { void *at; size_t n; } forgotten[4];
void jail_forget(void *at, unsigned long long n) {
  for (int i = 0; i < 4; i++) if (!forgotten[i].at) { forgotten[i].at = at; forgotten[i].n = n; return; }
}

// Requests that wait for a process to end, before they can start.
static char waiting[MOST][LINE];
static int waiting_n;

// Returns in a new process for each program, with the size of what jail_read gives.
uint64_t jail_next(void) {
  static char text[LINE];
  size_t n = 0;
  int ended = 0, jobs = jail_limits.jobs < 1 ? 1 : jail_limits.jobs > MOST ? MOST : jail_limits.jobs;
  // Bytes for a relayed process still to come on standard input, and which it is (-1 once it's gone).
  size_t pending = 0;
  int pending_job = -1;
  pid_t me = getpid();
  for (int i = 0; i < MOST; i++) job[i].from = job[i].to = -1;
  // A relayed process that ended without reading what it was sent doesn't end the server.
  signal(SIGPIPE, SIG_IGN);
  for (int i = 0; i < 4; i++) if (forgotten[i].at && forgotten[i].n) munmap(forgotten[i].at, forgotten[i].n);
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
    // The first request that waits and can start now: a relayed one doesn't wait for the JOBS.
    int w = 0;
    for (; w < waiting_n && !holding; w++)
      if (live < jobs || (waiting[w][strcspn(waiting[w], " ")] == ' ' && waiting[w][strcspn(waiting[w], " ") + 1] == '@')) break;
    if (w < waiting_n && !holding) {
      char program[LINE], out[LINE], in[LINE] = "/dev/null";
      int parts = sscanf(waiting[w], "%8191s %8191s %8191s", program, out, in);
      int relayed = parts >= 2 && out[0] == '@';
      {
        memmove(waiting[w], waiting[w + 1], (--waiting_n - w) * LINE);
        if (parts < 2 || (relayed && (!relay_name(out + 1) || job_named(out) >= 0))) { fprintf(stderr, "jail: a request is PROGRAM OUT [IN], or PROGRAM @NAME [SECONDS] of a NAME that's free\n"); continue; }
        int i = 0;
        while (i < MOST && job[i].pid) i++;
        if (i == MOST) { char line[LINE + 32]; emit(line, snprintf(line, sizeof line, "%s exit 70\n", out)); continue; }
        int down[2] = {-1, -1}, up[2] = {-1, -1};
        if (relayed && (pipe2(down, O_CLOEXEC) || pipe2(up, O_CLOEXEC))) { char line[LINE + 32]; emit(line, snprintf(line, sizeof line, "%s exit 70\n", out)); continue; }
        mark(TAKEN);
        pid_t p = fork();
        if (p == 0) {
          mark(BEGUN);
          sigprocmask(SIG_SETMASK, &usual, NULL);
          signal(SIGPIPE, SIG_DFL);
          if (relayed && parts == 3 && atoi(in) > 0) jail_limits.seconds = atoi(in);
          settle(program, out, relayed ? "" : in, me, down[0], up[1]);
          jail_inside = 1;
          return held_size;
        }
        if (relayed) { close(down[0]); close(up[1]); }
        if (p < 0) {
          if (relayed) { close(down[1]); close(up[0]); }
          char line[LINE + 32];
          emit(line, snprintf(line, sizeof line, "%s exit 70\n", out));
          continue;
        }
        job[i].pid = p;
        job[i].holds = !relayed && !strcmp(in, "-");
        job[i].from = relayed ? up[0] : -1;
        job[i].to = relayed ? down[1] : -1;
        strcpy(job[i].out, out);
        continue;
      }
    }
    char *end = memchr(text, '\n', n);
    if (end) {
      *end = 0;
      if (text[0] == '@') {
        // Bytes for a relayed process.
        char out[LINE], word[32];
        char *stop = NULL;
        int i = sscanf(text, "%8191s %31s", out, word) == 2 ? job_named(out) : -2;
        if (i != -2 && !strcmp(word, "end")) {
          // No more comes for it: it hears its input's end.
          if (i >= 0 && job[i].to >= 0) { close(job[i].to); job[i].to = -1; }
        } else {
          unsigned long long size = i == -2 ? 0 : strtoull(word, &stop, 10);
          if (i == -2 || !stop || *stop || word[0] < '0' || word[0] > '9' || size > BIGGEST) { fprintf(stderr, "jail: bytes for a process are @NAME SIZE, or @NAME end\n"); exit(70); }
          pending = size;
          pending_job = i;
        }
      } else if (waiting_n < MOST) strcpy(waiting[waiting_n++], text);
      else { fprintf(stderr, "jail: too many requests wait\n"); exit(70); }
      memmove(text, end + 1, n -= end + 1 - text);
      continue;
    }
    if (ended && !pending) {
      // No more comes for the relayed processes: they hear their input's end.
      int relays = 0;
      for (int i = 0; i < MOST; i++) {
        if (job[i].to >= 0) { close(job[i].to); job[i].to = -1; }
        relays += job[i].pid && job[i].out[0] == '@';
      }
      if (!live && !relays && !waiting_n) exit(0);
    }
    else if (n == sizeof text) { fprintf(stderr, "jail: a request is too long\n"); exit(70); }
    struct pollfd fds[MOST + 1];
    int which[MOST + 1], nfds = 0;
    fds[nfds] = (struct pollfd){ended || holding ? -1 : 0, POLLIN, 0}; which[nfds++] = -1;
    for (int i = 0; i < MOST; i++)
      if (job[i].pid && job[i].from >= 0) { fds[nfds] = (struct pollfd){job[i].from, POLLIN, 0}; which[nfds++] = i; }
    if (ppoll(fds, nfds, NULL, &usual) <= 0) continue;
    for (int f = 1; f < nfds; f++)
      if (fds[f].revents) { int i = which[f]; if (!relay_out(i)) close_relay(i); }
    if (!fds[0].revents) continue;
    if (pending) {
      static char chunk[65536];
      ssize_t k = read(0, chunk, pending < sizeof chunk ? pending : sizeof chunk);
      if (k < 0 && errno == EINTR) continue;
      if (k <= 0) { ended = 1; pending = 0; continue; }
      pending -= k;
      // Lost when the process is gone, or won't take it: it's the process's end.
      if (pending_job >= 0 && job[pending_job].pid && job[pending_job].to >= 0) {
        for (char *c = chunk; k > 0;) {
          ssize_t w = write(job[pending_job].to, c, k);
          if (w < 0 && errno == EINTR) continue;
          if (w <= 0) { close(job[pending_job].to); job[pending_job].to = -1; break; }
          c += w; k -= w;
        }
      }
      continue;
    }
    // A byte at a time, so that nothing after a request's line is taken from a process that hears on this input.
    ssize_t k = read(0, text + n, 1);
    if (k > 0) n += k; else if (k == 0 || errno != EINTR) ended = 1;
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
