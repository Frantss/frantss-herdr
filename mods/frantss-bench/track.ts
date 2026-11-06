// Keeping a block's data current: the checkout of the shown worktree, and loads that answer only
// the request still wanted (a later worktree or revision wins over an earlier one still running).
import type { Context } from "gpui-kit";
import type { SpaceInfo } from "herdr";
import { panes } from "herdr";
import { errorText } from "./code.ts";
import { placeFor } from "./data.ts";
import type { Place } from "./store.ts";

// A folder that was not a checkout, or could not be asked, is asked again this often.
const RETRY_MS = 10_000;

// Where a worktree's checkout is: the folder its space was made in, else where its first terminal
// is now (a space made at home has no folder of its own).
export function spaceFolder(space: SpaceInfo) {
  if (space.folder) return space.folder;
  const tabs = new Set(space.tabs.map((tab) => tab.id));
  return panes().find((pane) => tabs.has(pane.tab) && pane.cwd)?.cwd ?? "";
}

export class PlaceTracker {
  place: Place | null = null;
  status: "empty" | "loading" | "none" | "error" | "ready" = "loading";
  error: string | null = null;
  asked: string | null = null;
  askedAt = 0;

  // The checkout of the worktree's folder on its machine. A new worktree has no checkout until
  // Git answers for it, so nothing acts on the previous checkout meanwhile.
  current(space: SpaceInfo | null | undefined, cx: Context): Place | null {
    const cwd = space ? spaceFolder(space) : "";
    if (!space || !cwd) {
      this.status = "empty";
      this.place = null;
      this.asked = null;
      return null;
    }
    const machine = space.machine ?? null,
      key = JSON.stringify([machine, cwd]),
      retry =
        (this.status === "none" || this.status === "error") && Date.now() - this.askedAt > RETRY_MS;
    if (key !== this.asked || retry) {
      const previous = this.place;
      this.asked = key;
      this.askedAt = Date.now();
      this.place = null;
      this.status = "loading";
      // Called from render: the lookup starts after it (see Loader.want).
      cx.spawn(async (cx) => {
        await cx.sleep(0);
        try {
          const place = await placeFor(cwd, machine);
          if (this.asked !== key) return;
          // The same checkout keeps its object, so loads keyed by it stay.
          this.place = place && place.key === previous?.key ? previous : place;
          this.status = place ? "ready" : "none";
          this.error = null;
        } catch (error) {
          if (this.asked !== key) return;
          this.place = null;
          this.status = "error";
          this.error = errorText(error);
        }
        cx.notify();
      });
    }
    return this.place;
  }
}

export class Loader<T> {
  key: string | null = null;
  // The last answer and the request it answered; it stays while a newer request runs.
  value: T | null = null;
  valueKey: string | null = null;
  error: string | null = null;
  loading = false;

  want(key: string, load: () => Promise<T>, cx: Context) {
    if (key === this.key) return;
    this.key = key;
    this.loading = true;
    // An error belongs to the request that failed; a new request starts without one.
    this.error = null;
    // Called from render: `cx.spawn` runs its body at once, so the load starts after this render
    // and its notify can never land inside it, even when the answer is already cached.
    cx.spawn(async (cx) => {
      await cx.sleep(0);
      try {
        const value = await load();
        if (this.key !== key) return;
        this.value = value;
        this.valueKey = key;
        this.error = null;
      } catch (error) {
        if (this.key !== key) return;
        this.error = errorText(error);
      }
      this.loading = false;
      cx.notify();
    });
  }

  // The answer while it is for this prefix of the key (the same checkout, say); else null.
  for(prefix: string): T | null {
    return this.valueKey?.startsWith(prefix) ? this.value : null;
  }

  reset() {
    this.key = null;
    this.value = null;
    this.valueKey = null;
    this.error = null;
    this.loading = false;
  }
}
