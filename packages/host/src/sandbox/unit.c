// Every process inside one task's sandbox on macOS, found by asking the kernel, not by following parents.
// A Seatbelt sandbox is inherited by everything a process starts and cannot be shed, so membership is exact
// however a process detached itself. A process is in the task when the system says it may NOT write a file
// every Hypha sandbox denies (the canary), and MAY write the file only this task's sandbox allows (its mark).
//   unit list <canary> <mark>     print the pids
//   unit kill <canary> <mark>     SIGKILL them until none is left; prints how many; exit 1 if some remain
// Both files must exist: the check answers "denied" for a path that does not.
// Uses sandbox_check from libsystem_sandbox. It is not a documented interface; browsers use it.
#include <libproc.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
int sandbox_check(pid_t pid, const char *operation, int type, ...);
#define FILTER_PATH 1
#define NO_REPORT 0x40000000
static int members(const char *canary, const char *mark, pid_t *out, int max) {
  static pid_t pids[16384];
  int n = proc_listallpids(pids, sizeof pids), k = 0;
  for (int i = 0; i < n && k < max; i++) {
    pid_t p = pids[i];
    if (p <= 1 || p == getpid()) continue;
    if (sandbox_check(p, "file-write-data", FILTER_PATH | NO_REPORT, canary) != 1) continue;
    if (sandbox_check(p, "file-write-data", FILTER_PATH | NO_REPORT, mark) != 0) continue;
    out[k++] = p;
  }
  return k;
}
int main(int argc, char **argv) {
  if (argc != 4 || access(argv[2], F_OK) || access(argv[3], F_OK)) { fprintf(stderr, "unit list|kill <canary file> <mark file>, both existing\n"); return 2; }
  pid_t found[4096]; int n = members(argv[2], argv[3], found, 4096);
  if (!strcmp(argv[1], "list")) { for (int i = 0; i < n; i++) printf("%d\n", found[i]); return 0; }
  int total = 0;
  for (int round = 0; round < 50 && n > 0; round++) {
    for (int i = 0; i < n; i++) if (kill(found[i], SIGKILL) == 0) total++;
    usleep(100000);
    n = members(argv[2], argv[3], found, 4096);
  }
  printf("%d\n", total);
  return n ? 1 : 0;
}
