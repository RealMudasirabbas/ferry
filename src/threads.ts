// Node does file I/O on a pool of 4 threads by default, so "8 files at once" would really be 4.
// The pool is created on first use, so setting this before any file access is enough.
process.env.UV_THREADPOOL_SIZE ??= '16';
