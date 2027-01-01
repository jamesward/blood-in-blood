// native LIBRARY.pack BASE.pack [JOBS [SECONDS [MEGABYTES [BYTES [TOKENS]]]]]: runs programs that nobody trusts, each in a
// process that's locked in. jail/jail.c has how to ask for one. BASE is a small program that saves the others time. JOBS run
// at once, each for SECONDS, checking included, and in MEGABYTES of memory. Each program's source may have BYTES and
// TOKENS in all. Left out, these are 1, 25, 1100, 1048576 and 100000. With INBLOOD_TIMES=1 in its environment, each process
// writes to standard error how long the parts of its request took: the fork, reading the program, locking in, checking and
// running.
#define _GNU_SOURCE
#include "../jail/jail.h"
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>

bool native_serve(const uint8_t *library, size_t library_size, const uint8_t *base, size_t base_size);
uint32_t blood_last_trap_code(void);
const char *blood_last_trap_msg(void);
void jail_say(uint32_t code, const char *text, size_t n);

// Mapped, not read: its pages are the file's, which never count as the server's own memory, and are unmapped once the
// base is checked (jail_forget).
static uint8_t *file(const char *path, size_t *n) {
  int fd = open(path, O_RDONLY);
  struct stat st;
  if (fd < 0 || fstat(fd, &st)) { perror(path); exit(70); }
  *n = st.st_size;
  void *all = *n ? mmap(NULL, *n, PROT_READ, MAP_PRIVATE, fd, 0) : (void *)"";
  if (all == MAP_FAILED) { perror(path); exit(70); }
  close(fd);
  return all;
}

int main(int count, char **args) {
  if (count < 3) { fprintf(stderr, "native LIBRARY.pack BASE.pack [JOBS [SECONDS [MEGABYTES [BYTES [TOKENS]]]]]\n"); return 64; }
  // Programs can't see this process's environment, if it has none. The first is needed: a second thread
  // doesn't survive a fork. The others give memory back that's no longer used.
  // INBLOOD_TIMES=1 passes through: then each process says on standard error how long its request's parts took.
  static char *env[] = {"BLOOD_THREADS=1", "MALLOC_TRIM_THRESHOLD_=1000000", "MALLOC_MMAP_THRESHOLD_=131072", NULL, NULL};
  extern char **environ;
  if (!environ[0] || strcmp(environ[0], env[0])) {
    const char *times = getenv("INBLOOD_TIMES");
    if (times && !strcmp(times, "1")) env[3] = "INBLOOD_TIMES=1";
    execve("/proc/self/exe", args, env); perror("execve"); return 70;
  }
  const char *times = getenv("INBLOOD_TIMES");
  jail_limits.times = times && !strcmp(times, "1");
  if (count > 3) jail_limits.jobs = atoi(args[3]);
  if (count > 4 && atoi(args[4]) > 0) jail_limits.seconds = atoi(args[4]);
  if (count > 5 && atoi(args[5]) > 0) jail_limits.bytes = atoi(args[5]) * 1000000ULL;
  if (count > 6 && strtoull(args[6], NULL, 10) > 0) jail_limits.source = strtoull(args[6], NULL, 10);
  if (count > 7 && strtoull(args[7], NULL, 10) > 0) jail_limits.tokens = strtoull(args[7], NULL, 10);
  size_t library_size, base_size;
  uint8_t *library = file(args[1], &library_size), *base = file(args[2], &base_size);
  // Both are copied as they're read: once the base is checked, their pages go.
  if (library_size) jail_forget(library, library_size);
  if (base_size) jail_forget(base, base_size);
  if (native_serve(library, library_size, base, base_size)) _exit(jail_inside ? 0 : 70);
  // A trap stopped it. When the process may have no more memory, that's the program's fault, as in
  // inblood/run.blood, and the rest is ours. Codes are one more than those of `blood.compiler.trap_code`.
  if (blood_last_trap_code() == 7) {
    static const char text[] = "The program used too much memory.";
    static const char data[] = "[{\"file\":\"\",\"line\":0,\"column\":0,\"code\":\"memory\",\"message\":\"The program used too much memory.\"}]";
    jail_say(6, data, sizeof data - 1);  // As native/exports.blood says what's wrong: as data, then as text.
    jail_say(2, text, sizeof text - 1);
  } else {
    const char *text = blood_last_trap_msg();
    jail_say(4, text, strlen(text));
  }
  _exit(jail_inside ? 0 : 70);
}
