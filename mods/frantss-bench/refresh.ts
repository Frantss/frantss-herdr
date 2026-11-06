// The bench's one refresh owner, kept by the always-shown top bar: it watches a local checkout and
// raises the shared revision when it changes, so every bench block reads it again. A remote
// checkout, a linked worktree (its Git folder, where turns are recorded, is outside it) and a
// watch that stopped are checked on a timer instead.
import type { Context } from "gpui-kit";
import { watchFolder } from "herdr";
import { bumpRevision, type Place } from "./store.ts";

const POLL_MS = 15_000;
// Git's lock files and installed packages change with every command; they are not news.
const meaningful = (paths: string[]) =>
  paths.some((path) => !/\/\.git\/.*\.lock$|\/node_modules\//.test(path));

export class Refresher {
  place: Place | null = null;
  // The local checkout being watched; `failed`: the watch stopped, so the timer checks instead.
  watched: { key: string; token: number; failed: boolean } | null = null;
  token = 0;

  constructor(cx: Context) {
    cx.timer.every(POLL_MS, () => {
      const place = this.place,
        watched = this.watched;
      if (!place) return;
      const covered =
        !place.on &&
        place.gitDir.startsWith(`${place.root}/`) &&
        watched?.key === place.key &&
        !watched.failed;
      if (!covered) bumpRevision(place);
    });
  }

  // Follows the shown checkout. Each watch has its own token, so one for an earlier checkout ends
  // even if that checkout is shown again.
  follow(place: Place | null, cx: Context) {
    this.place = place;
    if (!place || place.on) {
      this.watched = null;
      return;
    }
    if (this.watched?.key === place.key) return;
    const token = ++this.token,
      root = place.root;
    this.watched = { key: place.key, token, failed: false };
    const live = () => this.watched?.token === token;
    cx.spawn(async (cx) => {
      try {
        while (live()) {
          if (!meaningful(await watchFolder(root))) continue;
          await cx.sleep(400);
          if (live()) bumpRevision(place);
        }
      } catch {
        if (live()) this.watched.failed = true;
      }
    });
  }

  stop() {
    this.place = null;
    this.watched = null;
  }
}
