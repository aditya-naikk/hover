// macOS: the controls of the window the user is working in, read through the
// Accessibility API, so the model can click them by number as on Windows.
//
// The reading runs in osascript (JavaScript for Automation with its
// Objective-C bridge), like Hover's other macOS input, so there is nothing
// native to compile. The script only walks the front app's windows and dumps
// raw attribute values; everything that interprets them is here, in plain
// TypeScript, and unit tested. Only roles, titles, descriptions, positions and
// sizes are read, never a field's contents (AXValue).
//
// Coordinates on macOS are points with the origin at the top-left of the main
// display, the same space Electron's screen API uses, so no conversion is needed.

import type { Command } from './drivers';

/** Something in the front window that can be clicked, in desktop points. */
export interface MacElement {
  kind: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

const US = String.fromCharCode(31); // between the fields of one control
const RS = String.fromCharCode(30); // between controls

// The roles worth listing, with the kind the model is shown (the same words as on Windows).
const ROLE_KINDS: Record<string, string> = {
  AXButton: 'button',
  AXMenuButton: 'button',
  AXDisclosureTriangle: 'button',
  AXPopUpButton: 'drop-down',
  AXComboBox: 'drop-down',
  AXCheckBox: 'checkbox',
  AXRadioButton: 'radio button',
  AXLink: 'link',
  AXMenuItem: 'menu item',
  AXMenuBarItem: 'menu item',
  AXTextField: 'text box',
  AXTextArea: 'text box',
  AXRow: 'row',
};

/**
 * The script osascript runs. Arguments: Hover's process id, the most elements
 * to visit, and a time budget in milliseconds. Prints "?untrusted" when Hover
 * may not use the Accessibility API, "" when no other app has a window in
 * front, otherwise one record per listed control.
 *
 * Not yet run on a real Mac: the Objective-C bridge calls here are the part
 * that needs checking on hardware.
 */
export const JXA_ELEMENTS = `ObjC.import('Cocoa');
ObjC.import('ApplicationServices');
ObjC.import('CoreGraphics');
function run(argv) {
  var hoverPid = Number(argv[0]), maxNodes = Number(argv[1]), budget = Number(argv[2]);
  var started = Date.now();
  if (!$.AXIsProcessTrusted()) return '?untrusted';
  var US = String.fromCharCode(31), RS = String.fromCharCode(30);
  var wanted = ${JSON.stringify(Object.keys(ROLE_KINDS))};
  // The frontmost ordinary window that is not Hover's: windows are listed front to back.
  var info = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, $.kCGNullWindowID))) || [];
  var pid = 0;
  for (var i = 0; i < info.length; i++) {
    if (info[i].kCGWindowLayer === 0 && info[i].kCGWindowOwnerPID !== hoverPid) { pid = info[i].kCGWindowOwnerPID; break; }
  }
  if (!pid) return '';
  function get(el, name) {
    var ref = Ref();
    try { if ($.AXUIElementCopyAttributeValue(el, $(name), ref) !== 0) return null; } catch (e) { return null; }
    return ref[0] || null;
  }
  function text(el, name) {
    var v = get(el, name);
    if (!v) return '';
    try { var s = ObjC.unwrap(ObjC.castRefToObject(v)); return typeof s === 'string' ? s : ''; } catch (e) { return ''; }
  }
  function described(el, name) {
    var v = get(el, name);
    if (!v) return '';
    try { return ObjC.unwrap(ObjC.castRefToObject($.CFCopyDescription(v))) || ''; } catch (e) { return ''; }
  }
  function children(el) {
    var v = get(el, 'AXChildren');
    if (!v) return [];
    try {
      var list = ObjC.castRefToObject(v), out = [];
      for (var i = 0; i < list.count; i++) out.push(list.objectAtIndex(i));
      return out;
    } catch (e) { return []; }
  }
  var clean = function (s) { return String(s).replace(new RegExp('[' + US + RS + ']', 'g'), ' '); };
  // Every window of that app: its open menus, sheets and pop-overs are windows of their own.
  var app = $.AXUIElementCreateApplication(pid);
  var windows = get(app, 'AXWindows');
  var queue = [];
  if (windows) { try { var w = ObjC.castRefToObject(windows); for (var j = 0; j < w.count; j++) queue.push(w.objectAtIndex(j)); } catch (e) {} }
  var records = [], visited = 0;
  while (queue.length && visited < maxNodes && Date.now() - started < budget) {
    var el = queue.shift();
    visited++;
    var role = text(el, 'AXRole');
    if (wanted.indexOf(role) >= 0) {
      records.push([role, text(el, 'AXSubrole'), clean(text(el, 'AXTitle')), clean(text(el, 'AXDescription')), described(el, 'AXPosition'), described(el, 'AXSize')].join(US));
    }
    var kids = children(el);
    for (var k = 0; k < kids.length; k++) queue.push(kids[k]);
  }
  return records.join(RS);
}`;

/** The osascript command that lists the controls. */
export function macElementsCommand(hoverPid: number, maxNodes = 4000, budgetMs = 1500): Command {
  return { file: 'osascript', args: ['-l', 'JavaScript', '-e', JXA_ELEMENTS, String(hoverPid), String(maxNodes), String(budgetMs)] };
}

/** Reads "x:12.000000 y:34.000000" (or w:/h:) out of an AXValue's description. */
export function parseAxPair(description: string, a: 'x' | 'w', b: 'y' | 'h'): [number, number] | null {
  const m = new RegExp(`\\b${a}\\s*[:=]\\s*(-?[\\d.]+)\\s*,?\\s*${b}\\s*[:=]\\s*(-?[\\d.]+)`).exec(description);
  if (!m) return null;
  const first = Number(m[1]);
  const second = Number(m[2]);
  return Number.isFinite(first) && Number.isFinite(second) ? [first, second] : null;
}

/**
 * Turns the script's output into listed controls: known roles only, a name
 * from the title or else the description, positive size, at most `max`.
 * Returns null when Hover may not use the Accessibility API.
 */
export function parseMacElements(raw: string, max = 90): MacElement[] | null {
  const text = raw.trim();
  if (text === '?untrusted') return null;
  const out: MacElement[] = [];
  for (const record of text.split(RS)) {
    if (out.length >= max) break;
    const [role = '', subrole = '', title = '', description = '', position = '', size = ''] = record.split(US);
    let kind = ROLE_KINDS[role];
    if (!kind) continue;
    if (role === 'AXRadioButton' && subrole === 'AXTabButton') kind = 'tab';
    if (role === 'AXTextField' && subrole === 'AXSearchField') kind = 'search box';
    const at = parseAxPair(position, 'x', 'y');
    const extent = parseAxPair(size, 'w', 'h');
    if (!at || !extent || extent[0] <= 0 || extent[1] <= 0) continue;
    const name = (title.trim() || description.trim()).replace(/\s+/g, ' ').slice(0, 80);
    out.push({ kind, name, x: Math.round(at[0]), y: Math.round(at[1]), width: Math.round(extent[0]), height: Math.round(extent[1]) });
  }
  return out;
}

/** Exposed for tests: the separators the script uses. */
export const SEPARATORS = { field: US, record: RS };
