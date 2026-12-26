// WebAssembly has no files. Everything the engine reads is in its memory.
int close(int fd) { return -1; }
int openat(int fd, const char *p, int how, ...) { return -1; }
int open(const char *p, int how, ...) { return -1; }
long long pread(int fd, void *b, unsigned long n, long long at) { return -1; }
int fstat(int fd, void *s) { return -1; }
int lstat(const char *p, void *s) { return -1; }
