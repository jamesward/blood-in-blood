// What a host of the jail calls. The rest is for jail.blood.
#ifndef JAIL_H
#define JAIL_H
// How many programs may run at once, how long each may take, and how much memory its process may have. A host
// sets these before it calls jail_next: native/main.c from its arguments.
struct jail_limits { int jobs, seconds; unsigned long long bytes; };
extern struct jail_limits jail_limits;
// Whether this is the process of a program, and not the server.
extern int jail_inside;
#endif
