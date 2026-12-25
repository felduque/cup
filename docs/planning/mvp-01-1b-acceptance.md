# CUP 1.1B — partial, not cleared for a pilot

Initial host snapshot: macOS, Node 26.15.1, Docker Desktop reported 8 CPUs and
4,106,539,008 bytes, five active containers. This is not a dedicated Linux host.
No shared cache, volumes, images or existing `.local` data qualify for removal.
Only the fresh task scratch archives and detached worktrees are disposable.

At the second `df -k .` sample (2,367,934,464 bytes free), use these
**independent** minimum budgets, not predictions of actual consumption:

| Fresh test | Required free bytes | Additional bytes |
|---|---:|---:|
| Cold image build (6 GiB) | 6,442,450,944 | 4,074,516,480 |
| 10k growth | 2,370,000,000 | 2,065,536 |
| 100k growth | 3,000,000,000 | 632,065,536 |
| 500k growth | 5,800,000,000 | 3,432,065,536 |
| 1M growth | 9,300,000,000 | 6,932,065,536 |

Use 2.3 GB + 7,000 bytes per **additional** row at each checkpoint.
Recheck actual space before every run; preserve the original 1.5 GiB stop floor.
An uncached reproducibility check, larger histories and the hour soak are pending.
