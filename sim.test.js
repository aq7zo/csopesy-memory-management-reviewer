// Simulator checks. Run: node sim.test.js
// Pulls the simulation section straight out of index.html so the page and the tests never drift.
const fs = require("fs"), assert = require("assert"), path = require("path");
const cut = (html, a, b) => html.slice(html.indexOf(a), html.indexOf(b));
const html = fs.readFileSync(__dirname + "/index.html", "utf8");
const src = cut(html, "/* ---------- simulation ---------- */", "/* ---------- render ---------- */");
const { paging, allocate, mapAt, storeAt, strip, split, EXAMS, UNITS, mkProcs } = new Function(src + "return{paging,allocate,mapAt,storeAt,strip,split,EXAMS,UNITS,mkProcs}")();

const B = ([v, u]) => v * UNITS[u];
const final = p => p.loads[p.loads.length - 1].frames;
const byId = (r, id) => r.P.find(p => p.id === id);

// Exam 1: paging parameters and translation table
const E1 = EXAMS.paging, r1 = paging({ las: B(E1.las), pas: B(E1.pas), page: B(E1.page), table: E1.table, addrs: E1.addrs });
assert.deepStrictEqual([r1.d, r1.pages, r1.p, r1.frames, r1.f], [11, 65536, 16, 262144, 18], "Exam 1 parameters");
assert.deepStrictEqual(r1.rows.map(x => [x.P, x.d, x.F, x.PA, x.res]),
  [[2, 4, 12, 24580, "Hit"], [5, 5, "I", "N/A", "Trap"], [1, 0, 20, 40960, "Hit"], [7, 4, 1, 2052, "Hit"]], "Exam 1 translation");

// Exam 2: swap the oldest waiting process, preemptive SJF
const E2 = EXAMS.swap, r2 = allocate(mkProcs(E2.procs), { free: E2.free, swap: true, algo: "srtf" });
assert.strictEqual(r2.last, "P3", "Exam 2 last to finish");
assert.deepStrictEqual(["P1", "P2", "P3", "P4", "P5"].map(id => final(byId(r2, id))),
  [[2, 3, 7, 6], [0, 1, 4, 5], [0, 1, 4, 5], [2, 3, 7, 6], [0, 1, 4, 5]], "Exam 2 frames");

// Exam 3: wait for frames, preemptive SJF
const E3 = EXAMS.wait, r3 = allocate(mkProcs(E3.procs), { free: E3.free, swap: false, algo: "srtf" });
assert.deepStrictEqual(mapAt(r3, E3.frames, 8),
  ["P3", "P3", "P1", "P4", "P4", "Free", "P3", "P1", "P1", "P1", "Free", "P3", "P4", "P4"], "Exam 3 map at time slice 8");
assert.strictEqual(r3.free[r3.free.length - 1], 2, "Exam 3 last free-frame value");
assert.deepStrictEqual(final(byId(r3, "P1")), [7, 8, 9, 2], "Exam 3 P1 frames");

// Exam 4: swap the least recently used process, preemptive SJF
const E4 = EXAMS.lru, r4 = allocate(mkProcs(E4.procs), { free: E4.free, swap: true, lru: true, algo: "srtf" });
assert.strictEqual(r4.last, "P2", "Exam 4 last to finish");
assert.deepStrictEqual(["P1", "P2", "P3", "P4", "P5"].map(id => final(byId(r4, id))),
  [[8, 9, 10, 11], [5, 6, 7, 0], [8, 9, 10, 11], [1, 2, 3, 4], [5, 6, 7, 0]], "Exam 4 frames");
assert.deepStrictEqual(mapAt(r4, E4.frames, 6),
  ["P5", "P4", "P4", "P4", "P4", "P5", "P5", "P5", "Free", "Free", "Free", "Free"], "Exam 4 map at time slice 6");
assert.deepStrictEqual([...storeAt(r4, 6)].sort(), ["P1", "P2"], "Exam 4 backing store at time slice 6");

// slide 26 proportional allocation example
assert.deepStrictEqual(split(62, [10, 127]).rows.map(x => x.floor), [4, 57], "proportional split");

// CPU reviewer's single-core simulate(), when that repo sits next to this one
let cpu = null;
try {
  const h = fs.readFileSync(path.join(__dirname, "../csopesy-cpu-scheduling-reviewer/index.html"), "utf8");
  cpu = new Function(cut(h, "/* ---------- simulation ---------- */", "/* ---------- render ---------- */") + "return simulate")();
} catch (e) { console.log("CPU reviewer not found next to this repo: skipping the cross-check"); }

// randomized invariants
const rnd = (lo, hi) => lo + Math.floor(Math.random() * (hi - lo + 1));
let cases = 0;
for (let iter = 0; iter < 1500; iter++) {
  const m = rnd(3, 16), free = [...Array(m).keys()].sort(() => Math.random() - .5).slice(0, rnd(Math.ceil(m / 2), m));
  const n = rnd(1, 7), ps = [...Array(n)].map((_, i) => ({ id: "P" + (i + 1), at: rnd(0, 8), bt: rnd(1, 9), pages: rnd(1, free.length), pr: rnd(1, 4) }));
  const q = rnd(1, 4);
  for (const algo of ["fcfs", "sjf", "prio", "srtf", "rr"]) for (const fm of ["wait", "swap", "lru"]) {
    const swap = fm !== "wait", lru = fm === "lru";
    const tag = `${algo} ${fm} q=${q} free=${free} ${JSON.stringify(ps)}`;
    const r = allocate(ps, { free, swap, lru, algo, q }), all = new Set(free);
    const got = Object.fromEntries(ps.map(p => [p.id, 0]));
    for (const s of r.steps) {
      const owned = Object.values(s.held).flat();
      assert.strictEqual(new Set(owned).size, owned.length, "frame with two owners " + tag);
      assert.deepStrictEqual(new Set([...owned, ...s.free]), all, "frames lost or invented " + tag);
      assert.strictEqual(owned.length + s.free.length, all.size, "frame counted twice " + tag);
      Object.entries(s.held).forEach(([id, fr]) => assert.strictEqual(fr.length, ps.find(p => p.id === id).pages, "wrong frame count " + tag));
      if (s.p) { assert.ok(s.held[s.p], `${s.p} runs without memory ` + tag); got[s.p] += s.e - s.s; }
      // the backing store holds only swapped-out processes, never one that is in memory
      s.out.forEach(id => assert.ok(!s.held[id], `${id} is in memory and in the backing store ` + tag));
      if (!swap) assert.strictEqual(s.out.length, 0, "wait mode swapped " + tag);
      if (lru) assert.strictEqual(s.memQ.length, 0, "an LRU arrival was left waiting " + tag);
      // the looping free-frame strip holds every offered frame once, and the next load takes its front
      const st = strip(r, s);
      assert.strictEqual(st.order.length, all.size, "strip length " + tag);
      assert.deepStrictEqual(new Set(st.order), all, "strip frames " + tag);
      if (st.next) assert.deepStrictEqual(st.next.fr, st.order.slice(0, st.next.fr.length), `next load is not the strip front at t=${s.s} ` + tag);
    }
    assert.deepStrictEqual(new Set(r.free), all, "frames missing at the end " + tag);
    ps.forEach((p, i) => {
      assert.strictEqual(got[p.id], p.bt, p.id + " did not get its full burst " + tag);
      if (!swap) assert.strictEqual(r.P[i].loads.length, 1, p.id + " lost its frames in wait mode " + tag);
    });
    // with room for everyone, memory never matters: same schedule as the CPU reviewer
    if (cpu && ps.reduce((a, p) => a + p.pages, 0) <= free.length)
      assert.deepStrictEqual(r.P.map(p => p.ct), cpu(ps, algo, q).P.map(p => p.ct), "differs from CPU reviewer " + tag);
    cases++;
  }
}
// Hex mode: the padded display and the practice-mode marking, cut out of the render section
const { hx, hexSteps, decSteps, norm } = new Function(cut(html, "const HW={la:8", "const fmt=") +
  cut(html, "const norm={num:", "function applyLock") + "return{hx,hexSteps,decSteps,norm}")();
assert.deepStrictEqual([hx(12, 2), hx(24580, 8), hx(40960, 8), hx(2052, 8), hx(4, 4)],
  ["0C", "00006004", "0000A000", "00000804", "0004"], "hex column widths");
// the exam's padded hex, a bare hex answer and an 0x-prefixed one all mark the same
assert.strictEqual(new Set(["00006004", "6004", "0x6004"].map(norm.hex)).size, 1, "hex marked by value");
assert.notStrictEqual(norm.hex("6004"), norm.hex("6005"), "different hex values differ");
assert.strictEqual(norm.hex("zz"), "?zz", "non-hex is never a match");
assert.deepStrictEqual(["H", "h", "Hit", "T", "trap"].map(norm.res), ["hit", "hit", "hit", "trap", "trap"], "H and T accepted");

// the remainders of the repeated division by 16, read bottom to top, spell the hex answer
[24580, 910, 2052, 40960, 0, 15].forEach(v =>
  assert.strictEqual(hexSteps(v).map(s => s.r).reverse().join(""), hx(v, 0), "hex by repeated division: " + v));
assert.deepStrictEqual(hexSteps(910).map(s => [s.n, s.q, s.r]), [[910, 56, "E"], [56, 3, "8"], [3, 0, "3"]], "910 = 38E");

// the other direction: each digit times 16 to its place, summed, is the value again
[24580, 4100, 10245, 2052, 40960, 0, 15].forEach(v =>
  assert.strictEqual(decSteps(v).reduce((a, s) => a + s.d * s.p, 0), v, "hex expanded by place: " + v));
assert.deepStrictEqual(decSteps(4100).map(s => [s.c, s.k, s.d, s.p]),
  [["1", 3, 1, 4096], ["0", 2, 0, 256], ["0", 1, 0, 16], ["4", 0, 4, 1]], "0x1004 by place");
assert.deepStrictEqual(decSteps(0xC05).map(s => [s.c, s.d]), [["C", 12], ["0", 0], ["5", 5]], "letter digits carry their value");

console.log(`all checks passed (${cases} randomized runs)`);
