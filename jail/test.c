// What test.sh asks for, tried from inside of the jail.
#define _GNU_SOURCE
#include "jail.h"
#include <fcntl.h>
#include <signal.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <unistd.h>

uint64_t jail_next(void);
uint64_t jail_hear(void);
void jail_read(uint8_t *out, size_t n);
void jail_say(uint32_t code, const char *text, size_t n);

int main(void) {
  jail_limits.jobs = 2; jail_limits.seconds = 1;
  int spare = open("/etc/passwd", O_RDONLY);  // One that the server forgot to close.
  char what[64] = "", said[64];
  uint64_t n = jail_next();
  if (n >= sizeof what) _exit(1);
  jail_read((uint8_t *)what, n);
  what[strcspn(what, "\n")] = 0;
#define IS(word) if (!strcmp(what, word))
  IS("nothing") jail_say(1, "hi", 2);
  IS("hear") { n = jail_hear(); jail_read((uint8_t *)said, n); jail_say(1, said, n); }
  IS("memory") { char *volatile p = malloc(4000000000u); jail_say(1, p ? "some" : "none", 4); }
  IS("files") { char c; jail_say(1, read(spare, &c, 1) == 1 ? "some" : "none", 4); }
  IS("spin") for (volatile int k = 0;; k++) {}
  IS("stderr") { char c; jail_say(1, read(2, &c, 1) == 1 ? "some" : "none", 4); }
  IS("stdin") jail_say(1, write(0, "x", 1) == 1 ? "some" : "none", 4);
  IS("open") open("/etc/passwd", O_RDONLY);
  IS("socket") syscall(SYS_socket, 2, 1, 0);
  IS("exec") execl("/bin/true", "true", NULL);
  IS("fork") fork();
  IS("kill") syscall(SYS_kill, getppid(), 0);
  IS("ptrace") syscall(SYS_ptrace, 0, 0, 0, 0);
  IS("executable") mmap(NULL, 4096, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  IS("protect") mprotect(what, 1, PROT_READ | PROT_EXEC);
  IS("alarm") alarm(0);
  IS("unlink") unlink("/tmp/none");
  _exit(0);
}
