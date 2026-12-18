// What confines one task on a host. macOS: Seatbelt. Linux: bubblewrap. One interface over both. Windows has
// neither, and nothing here stands in for them yet: a host there cannot confine, says so, and so takes only
// its owner's own work with confinement off (the host decides that; see host.ts).
//
// A task reads only what it is given: its work copy, the folders named here, and the system's own paths
// (programs, libraries, certificates). It does not read the rest of the owner's home folder. It writes only
// its work copy, a temp folder of its own, and the folders named here. Its only way out to the network is
// the one port its proxy listens on. Everything it starts is inside the same limits and cannot leave them,
// which is what lets a stop end the task as one unit.
import type { Subprocess } from "bun";
import { bubblewrap } from "./bubblewrap";
import { seatbelt } from "./seatbelt";

export interface Spec {
  /** The task's work copy: readable, writable, and where the command starts. */
  work: string;
  /** More it may read: a harness's own folders, toolchains kept under the home folder. */
  read: string[];
  /** More it may write (and read). */
  write: string[];
  /**
   * What it may not read though it lies inside something given to read: other work's records in a folder a
   * harness needs for its settings. A folder given to write inside one of these stays open. macOS only yet:
   * the Linux driver refuses a spec that names any, so that nothing is left open by not being understood.
   */
  hide?: string[];
  /**
   * Files it may write in a folder it may not otherwise write: each a path, and every path that begins with
   * it, because a program replaces a file by writing another beside it under a longer name. macOS only yet,
   * as `hide` is.
   */
  files?: string[];
  /** The port on this machine its proxy listens on. Nothing else on the network is reachable. */
  proxyPort: number;
  /** Folders of local sockets it may connect to. */
  sockets: string[];
  /**
   * The whole environment of the command. The driver adds the proxy and temp-folder settings, and a home
   * folder of the task's own when `HOME` is not given here. (On macOS a refused read is "not permitted",
   * not "no such file", and many tools stop on that: a `HOME` the task may not read breaks them.)
   */
  env: Record<string, string>;
  command: string[];
  /** Names of more environment variables to point at the task's temp folder, for tools that do not go by TMPDIR. */
  tmpAs?: string[];
}

export interface Running {
  /** The command. Its end is not the task's end: see `end`. */
  process: Subprocess<"ignore" | "pipe", "pipe", "pipe">;
  /** The temp folder made for this task, removed by `end`. */
  tmp: string;
  /** Every process inside this task's limits right now, however it detached itself. */
  members(): Promise<number[]>;
  /** Kill everything inside and clean up. Resolves, with how many it killed, only when nothing is left. */
  end(): Promise<number>;
}

export interface Sandbox {
  name: "seatbelt" | "bubblewrap" | "none";
  /** Null when this machine can confine a task; otherwise what is missing, in words for the host's owner. */
  missing(): Promise<string | null>;
  start(spec: Spec): Promise<Running>;
  /** End what an earlier host process left running when it died. Returns how many processes it killed. Call before any task starts. */
  reap(): Promise<number>;
}

/** The driver for this machine. `state` is the host's own folder, which no task may write: the drivers keep what they build and their markers there. */
export function pick(state: string): Sandbox {
  if (process.platform === "darwin") return seatbelt(state);
  if (process.platform === "linux") return bubblewrap(state);
  return none(process.platform === "win32" ? "Windows" : process.platform);
}

/** A machine with no sandbox Hypha knows: it says what is missing, and is never asked to start a task. */
export function none(system: string): Sandbox {
  const why = `Hypha has no sandbox for ${system}: it confines tasks on macOS and Linux only.`;
  return {
    name: "none",
    missing: async () => why,
    reap: async () => 0,
    start() {
      throw new Error(why);
    },
  };
}
