// What a host of the jail calls. The rest is for jail.blood.
#ifndef JAIL_H
#define JAIL_H
// How many programs may run at once, how long each may take, checking included, and how much memory its process may
// have. `source` and `tokens` are the most that a program's source may have, as in `inblood.Program`. A host sets these
// before it calls jail_next: native/main.c from its arguments.
// With `times`, each process writes to standard error how long the parts of its request took.
struct jail_limits { int jobs, seconds; unsigned long long bytes, source, tokens; int times; };
extern struct jail_limits jail_limits;
// Whether this is the process of a program, and not the server.
extern int jail_inside;
// A mapping that nothing reads once the base is checked, such as the library's file: jail_next unmaps it then, so
// that neither the server nor its processes hold its pages.
void jail_forget(void *at, unsigned long long n);
#endif
