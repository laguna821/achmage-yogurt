import { execFileSync } from 'node:child_process'

let selected: string[] | undefined
/** wlroots desktops are not detected by Chromium. Use the running Secret Service,
 * never basic/plaintext, and leave supported desktops' normal wallet selection alone. */
export function browserStorageArgs(): string[] {
  if (selected) return selected
  selected = []
  if (process.platform !== 'linux' || !/(?:^|:)(niri|sway|Hyprland)(?:$|:)/i.test(process.env.XDG_CURRENT_DESKTOP || '')) return selected
  try {
    const names = execFileSync('busctl', ['--user', 'list', '--no-pager', '--no-legend'], { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] })
    if (/^org\.freedesktop\.secrets\s/m.test(names)) selected = ['--password-store=gnome-libsecret']
  } catch { /* Browser handles unavailable credential storage; no plaintext override. */ }
  return selected
}
