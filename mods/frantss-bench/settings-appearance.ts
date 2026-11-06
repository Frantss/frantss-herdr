// Settings → Appearance (C5nd9l): not built yet, so the page shows only its title.
import type { Element } from "gpui-kit";
import { div } from "gpui-kit";
import { colors } from "./ui.ts";

export class AppearanceSettings {
  render(): Element {
    return div().p(20).text_size(15).text_color(colors().foreground).child("Appearance");
  }
}
