import { describe, expect, it } from 'vitest';
import { JXA_ELEMENTS, macElementsCommand, parseAxPair, parseMacElements, SEPARATORS } from '../src/main/actions/mac-elements';

const { field: US, record: RS } = SEPARATORS;
const rec = (...f: string[]) => f.join(US);
const pos = (x: number, y: number) => `<AXValue 0x6000> {value = x:${x.toFixed(6)} y:${y.toFixed(6)} type = kAXValueCGPointType}`;
const size = (w: number, h: number) => `<AXValue 0x6001> {value = w:${w.toFixed(6)} h:${h.toFixed(6)} type = kAXValueCGSizeType}`;

describe('reading AXValue descriptions', () => {
  it('reads points and sizes, negative and fractional too', () => {
    expect(parseAxPair(pos(120, 45.5), 'x', 'y')).toEqual([120, 45.5]);
    expect(parseAxPair(pos(-1440, 30), 'x', 'y')).toEqual([-1440, 30]);
    expect(parseAxPair(size(30, 20), 'w', 'h')).toEqual([30, 20]);
    expect(parseAxPair('', 'x', 'y')).toBeNull();
    expect(parseAxPair('<AXValue> {value = (null)}', 'w', 'h')).toBeNull();
  });
});

describe('turning the script output into listed controls', () => {
  it('maps roles to the kinds used on Windows, names from title then description', () => {
    const raw = [
      rec('AXButton', '', '', '8', pos(100, 200), size(40, 30)),
      rec('AXRadioButton', 'AXTabButton', 'General', '', pos(10, 10), size(80, 24)),
      rec('AXTextField', 'AXSearchField', '', 'Search', pos(300, 10), size(200, 22)),
      rec('AXLink', '', 'Sign in', 'ignored when there is a title', pos(5, 5), size(50, 16)),
    ].join(RS);
    expect(parseMacElements(raw)).toEqual([
      { kind: 'button', name: '8', x: 100, y: 200, width: 40, height: 30 },
      { kind: 'tab', name: 'General', x: 10, y: 10, width: 80, height: 24 },
      { kind: 'search box', name: 'Search', x: 300, y: 10, width: 200, height: 22 },
      { kind: 'link', name: 'Sign in', x: 5, y: 5, width: 50, height: 16 },
    ]);
  });

  it('skips unknown roles, missing or empty geometry, and stops at the limit', () => {
    const raw = [
      rec('AXGroup', '', 'Pad', '', pos(0, 0), size(10, 10)),
      rec('AXButton', '', 'No size', '', pos(0, 0), ''),
      rec('AXButton', '', 'Zero', '', pos(0, 0), size(0, 10)),
      rec('AXButton', '', 'A', '', pos(0, 0), size(10, 10)),
      rec('AXButton', '', 'B', '', pos(0, 0), size(10, 10)),
    ].join(RS);
    expect(parseMacElements(raw)?.map((e) => e.name)).toEqual(['A', 'B']);
    expect(parseMacElements(raw, 1)?.map((e) => e.name)).toEqual(['A']);
    expect(parseMacElements('')).toEqual([]);
  });

  it('reports no list at all when Hover may not use the Accessibility API', () => {
    expect(parseMacElements('?untrusted\n')).toBeNull();
  });
});

describe('the osascript command', () => {
  it('passes only numbers as arguments, the script as one fixed string', () => {
    const cmd = macElementsCommand(4242, 100, 900);
    expect(cmd.file).toBe('osascript');
    expect(cmd.args.slice(0, 3)).toEqual(['-l', 'JavaScript', '-e']);
    expect(cmd.args[3]).toBe(JXA_ELEMENTS);
    expect(cmd.args.slice(4)).toEqual(['4242', '100', '900']);
  });

  it('never reads a field’s contents', () => {
    expect(JXA_ELEMENTS).not.toMatch(/'AXValue'/);
  });
});

// The script cannot run here, so it is run against a stand-in for the macOS
// APIs it calls: this checks its own logic (which app, which windows, the walk,
// the limits, the output), not the Objective-C bridge itself.
describe('the script, against a stand-in Accessibility tree', () => {
  type Node = { attrs: Record<string, unknown>; children?: Node[] };
  const nsArray = (items: unknown[]) => ({ count: items.length, objectAtIndex: (i: number) => items[i] });
  const desc = (s: string) => ({ __desc: s });

  function simulate(opts: { trusted?: boolean; windows: { layer: number; pid: number }[]; apps: Record<number, Node[]>; argv?: string[]; now?: () => number }) {
    const $ = Object.assign((s: string) => s, {
      AXIsProcessTrusted: () => opts.trusted !== false,
      kCGWindowListOptionOnScreenOnly: 1,
      kCGWindowListExcludeDesktopElements: 16,
      kCGNullWindowID: 0,
      CGWindowListCopyWindowInfo: () => opts.windows.map((w) => ({ kCGWindowLayer: w.layer, kCGWindowOwnerPID: w.pid })),
      AXUIElementCreateApplication: (pid: number) => ({ app: pid }),
      AXUIElementCopyAttributeValue: (el: { app?: number } & Partial<Node>, name: string, ref: unknown[]) => {
        if (el.app !== undefined) {
          if (name !== 'AXWindows' || !opts.apps[el.app]) return -25205;
          ref[0] = nsArray(opts.apps[el.app]!);
          return 0;
        }
        if (name === 'AXChildren') {
          if (!el.children) return -25205;
          ref[0] = nsArray(el.children);
          return 0;
        }
        const v = el.attrs![name];
        if (v === undefined) return -25205;
        ref[0] = v;
        return 0;
      },
      CFCopyDescription: (v: { __desc: string }) => v.__desc,
    });
    const ObjC = { import: () => undefined, deepUnwrap: (x: unknown) => x, castRefToObject: (x: unknown) => x, unwrap: (x: unknown) => x };
    const Ref = () => [] as unknown[];
    const Now = { now: opts.now ?? (() => 0) };
    const runFn = new Function('$', 'ObjC', 'Ref', 'Date', `${JXA_ELEMENTS}\nreturn run;`)($, ObjC, Ref, Now) as (argv: string[]) => string;
    return runFn(opts.argv ?? ['100', '4000', '1500']);
  }

  const button = (name: string, x: number): Node => ({ attrs: { AXRole: 'AXButton', AXDescription: name, AXPosition: desc(pos(x, 50)), AXSize: desc(size(40, 30)) } });
  const calculator: Node[] = [
    {
      attrs: { AXRole: 'AXWindow', AXTitle: 'Calculator' },
      children: [{ attrs: { AXRole: 'AXGroup' }, children: [button('7', 10), button('8', 60), { attrs: { AXRole: 'AXTextField', AXValue: 'secret', AXPosition: desc(pos(0, 0)), AXSize: desc(size(200, 20)) } }] }],
    },
  ];

  it('lists the controls of the frontmost window that is not Hover’s, never reading field contents', () => {
    // Hover (pid 100) is in front, then a menu-bar item (layer 25), then Calculator (pid 7).
    const out = simulate({ windows: [{ layer: 0, pid: 100 }, { layer: 25, pid: 9 }, { layer: 0, pid: 7 }], apps: { 7: calculator } });
    expect(out).not.toContain('secret');
    expect(parseMacElements(out)).toEqual([
      { kind: 'button', name: '7', x: 10, y: 50, width: 40, height: 30 },
      { kind: 'button', name: '8', x: 60, y: 50, width: 40, height: 30 },
      { kind: 'text box', name: '', x: 0, y: 0, width: 200, height: 20 },
    ]);
  });

  it('answers untrusted, or nothing when no other app has a window', () => {
    expect(simulate({ trusted: false, windows: [], apps: {} })).toBe('?untrusted');
    expect(simulate({ windows: [{ layer: 0, pid: 100 }], apps: {} })).toBe('');
  });

  it('stops at the visit limit and at the time budget', () => {
    const one = simulate({ windows: [{ layer: 0, pid: 7 }], apps: { 7: calculator }, argv: ['100', '3', '1500'] });
    // Window, group, then the first button: three visits.
    expect(parseMacElements(one)?.map((e) => e.name)).toEqual(['7']);
    let t = 0;
    const slow = simulate({ windows: [{ layer: 0, pid: 7 }], apps: { 7: calculator }, now: () => (t += 1000) });
    expect(parseMacElements(slow)).toEqual([]);
  });
});
