"""从清洁教师包生成零依赖离线标注页，导出可直接交给 freeze 的标签 JSON。"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import date
from pathlib import Path


SCRIPT_DIR = Path(__file__).resolve().parent
ROOT = SCRIPT_DIR.parent

# 必须与 stress_gate.LABEL_KINDS 完全一致；freeze 用集合相等校验四类键。
LABEL_KINDS = (
    "unexplained_oov",
    "annotated_oov",
    "definition_method",
    "guessing_target",
)
IDENTITY_KEYS = ("group", "paper_id", "group_id", "passage")
SCHEMA_VERSION = 2
EXPORT_INSTRUCTIONS = (
    "Fill all four arrays and change every status to complete before freeze."
)


def normalize_label(text: str) -> str:
    """折叠空白，供导出字符串与 freeze 的 strip/casefold 去重对齐。"""
    return " ".join(text.split())


def validate_packet(packet: dict) -> dict:
    if not isinstance(packet, dict):
        raise ValueError("教师包必须是 JSON 对象")
    items = packet.get("items")
    if not isinstance(items, list) or not items:
        raise ValueError("教师包缺少非空 items")
    for index, item in enumerate(items):
        if not isinstance(item, dict):
            raise ValueError(f"items[{index}] 不是对象")
        for key in IDENTITY_KEYS:
            if not str(item.get(key) or "").strip():
                raise ValueError(f"items[{index}] 缺少 {key}")
        if not isinstance(item.get("text"), str) or not item["text"].strip():
            raise ValueError(f"items[{index}] 缺少学生可见 text")
    return packet


def load_packet(path: Path) -> dict:
    return validate_packet(json.loads(path.read_text(encoding="utf-8")))


def make_synthetic_packet() -> dict:
    """虚构材料，仅供界面验收与单元测试，不含真实试卷正文。"""
    nonce = [
        "zorbax", "glorp", "quorin", "wibble", "skarn", "vexil",
        "blint", "tesser", "pebbletron", "kestrelon", "nebulex", "flumette",
    ]
    items = []
    for index, word in enumerate(nonce):
        group = "reserve2" if index < 6 else "blind2"
        local = index % 6
        paper_id = f"paper-synth-{group}-{local + 1:02d}"
        passage = "ABCD"[local % 4]
        group_id = f"group-synth-{group}-{passage.lower()}-{local + 1:02d}"
        text = (
            f"The {word} sample is for teacher marking practice only. "
            f"A pedestrian（行人）waited beside the bench. "
            f"She is a dab hand at sorting glass beads. "
            f"Researchers wrote that a flume is a narrow water channel.\n"
            f"A. {word}  B. pebble  C. channel  D. bench"
        )
        items.append({
            "group": group,
            "paper_id": paper_id,
            "passage": passage,
            "group_id": group_id,
            "file": f"{index + 1:02d}-{paper_id}-{passage}.md",
            "text": text,
        })
    return {
        "schema_version": SCHEMA_VERSION,
        "mode": "synthetic_demo_without_real_exam_text",
        "groups": ["reserve2", "blind2"],
        "items": items,
    }


def empty_annotations(packet: dict) -> list[dict]:
    return [
        {"complete": False, "labels": {kind: [] for kind in LABEL_KINDS}}
        for _ in packet["items"]
    ]


def build_labels_payload(packet: dict, annotations: list[dict]) -> dict:
    """生成 freeze --labels 所需文档；labels 键集合必须恰好为四类。"""
    if len(annotations) != len(packet["items"]):
        raise ValueError("标注状态数量必须与教师包材料篇数一致")
    assignments = []
    for item, annotation in zip(packet["items"], annotations, strict=True):
        labels = {}
        raw_labels = annotation.get("labels") or {}
        for kind in LABEL_KINDS:
            words = []
            seen: set[str] = set()
            for raw in raw_labels.get(kind, []):
                if not isinstance(raw, str):
                    raise ValueError(f"{kind} 标签必须是字符串")
                text = normalize_label(raw)
                if not text:
                    raise ValueError(f"{kind} 标签不能为空白")
                key = text.casefold()
                if key in seen:
                    continue
                seen.add(key)
                words.append(text)
            labels[kind] = words
        assignments.append({
            "group": item["group"],
            "paper_id": item["paper_id"],
            "group_id": item["group_id"],
            "passage": item["passage"],
            "status": "complete" if annotation.get("complete") else "draft",
            "labels": labels,
        })
    return {
        "schema_version": SCHEMA_VERSION,
        "instructions": EXPORT_INSTRUCTIONS,
        "assignments": assignments,
    }


def embed_json(value) -> str:
    raw = json.dumps(value, ensure_ascii=False, indent=2)
    return (
        raw.replace("<", "\\u003c")
        .replace(">", "\\u003e")
        .replace("&", "\\u0026")
    )


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--packet", type=Path,
        help="export_teacher_gold_packet.py 写出的 teacher-gold-packet.json",
    )
    parser.add_argument("--output", type=Path, required=True, help="自包含 HTML 路径")
    parser.add_argument(
        "--demo", action="store_true",
        help="使用内置合成材料生成验收页（禁止用于金标准冻结）",
    )
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    if args.demo:
        packet = make_synthetic_packet()
    elif args.packet:
        packet = load_packet(args.packet)
    else:
        print("请提供 --packet，或使用 --demo 生成合成验收页。", file=sys.stderr)
        return 2
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(render_html(packet), encoding="utf-8")
    return 0


CSS = r"""
:root {
  --bg: #f4f1ea;
  --paper: #fffdf8;
  --ink: #1c1915;
  --muted: #6b645b;
  --line: #e4ddd2;
  --accent: #1f4b99;
  --unexplained: #b42318;
  --unexplained-bg: #fde8e6;
  --annotated: #9a6700;
  --annotated-bg: #fff3d6;
  --definition: #0f6b4c;
  --definition-bg: #d9f3e8;
  --guessing: #5b2aa8;
  --guessing-bg: #eee4ff;
  --ok: #0f6b4c;
  --shadow: 0 10px 30px rgba(40, 30, 16, 0.08);
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  min-height: 100%;
  background: var(--bg);
  color: var(--ink);
  font: 15px/1.55 ui-sans-serif, system-ui, -apple-system, "PingFang SC",
    "Hiragino Sans GB", "Noto Sans SC", sans-serif;
}
button, input { font: inherit; }
body { display: flex; flex-direction: column; min-height: 100vh; }
.topbar {
  position: sticky; top: 0; z-index: 5;
  display: flex; align-items: center; gap: 16px; flex-wrap: wrap;
  padding: 14px 20px;
  background: rgba(244, 241, 234, 0.92);
  backdrop-filter: blur(12px);
  border-bottom: 1px solid var(--line);
}
.brand { display: flex; flex-direction: column; gap: 2px; min-width: 220px; }
.brand h1 { margin: 0; font-size: 18px; letter-spacing: -0.02em; }
.brand p { margin: 0; color: var(--muted); font-size: 12px; }
.progress {
  flex: 1; min-width: 220px;
  display: flex; flex-direction: column; gap: 6px;
}
.progress strong { font-size: 13px; }
.bar {
  height: 8px; background: #e8e1d6; border-radius: 99px; overflow: hidden;
}
.bar > span {
  display: block; height: 100%; width: 0; background: var(--accent);
  border-radius: inherit;
}
.actions { display: flex; gap: 8px; flex-wrap: wrap; }
.btn {
  border: 1px solid var(--line);
  background: var(--paper);
  color: var(--ink);
  border-radius: 10px;
  padding: 8px 12px;
  cursor: pointer;
}
.btn:hover { border-color: #cfc6b8; }
.btn.primary {
  background: var(--accent); color: #fff; border-color: var(--accent);
}
.layout {
  flex: 1;
  display: grid;
  grid-template-columns: 280px 1fr;
  min-height: 0;
}
.sidebar {
  border-right: 1px solid var(--line);
  overflow: auto;
  padding: 12px;
  background: #f7f3ec;
}
.side-item {
  width: 100%;
  text-align: left;
  border: 1px solid transparent;
  background: transparent;
  border-radius: 12px;
  padding: 10px 10px 10px 12px;
  cursor: pointer;
  display: flex; gap: 8px; align-items: flex-start;
}
.side-item:hover { background: rgba(255,255,255,0.6); }
.side-item.active {
  background: var(--paper);
  border-color: var(--line);
  box-shadow: var(--shadow);
}
.dot {
  width: 10px; height: 10px; border-radius: 50%; margin-top: 5px;
  border: 2px solid #b7afa4; flex: none;
}
.dot.has { border-color: var(--accent); background: #c9d7f2; }
.dot.done { border-color: var(--ok); background: var(--ok); }
.side-meta { font-size: 11px; color: var(--muted); }
.side-title { font-size: 13px; font-weight: 650; }
.main { overflow: auto; padding: 18px 22px 40px; }
.panel {
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: 16px;
  box-shadow: var(--shadow);
  padding: 18px 20px;
}
.help {
  color: var(--muted);
  font-size: 13px;
  line-height: 1.65;
  margin: 0 0 14px;
  padding: 12px 14px;
  background: #f7f4ee;
  border-radius: 12px;
}
.help ol { margin: 6px 0 0; padding-left: 18px; }
.palette {
  display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px;
}
.kind, .tool {
  border: 1px solid var(--line);
  background: #fff;
  border-radius: 999px;
  padding: 7px 12px;
  cursor: pointer;
  display: inline-flex; align-items: center; gap: 7px;
}
.kind.active, .tool.active {
  outline: 2px solid var(--accent); outline-offset: 1px;
}
.swatch { width: 10px; height: 10px; border-radius: 50%; }
.swatch.unexplained_oov { background: var(--unexplained); }
.swatch.annotated_oov { background: var(--annotated); }
.swatch.definition_method { background: var(--definition); }
.swatch.guessing_target { background: var(--guessing); }
h2 { margin: 8px 0 12px; font-size: 16px; }
.passage {
  white-space: pre-wrap;
  font-size: 17px;
  line-height: 1.85;
  user-select: none;
}
.word {
  cursor: pointer;
  border-radius: 5px;
  padding: 0 1px;
  touch-action: manipulation;
}
.word:hover { outline: 1px dashed #b7afa4; }
.word.drag { background: #dbe7ff; }
.word.unexplained_oov {
  background: var(--unexplained-bg); color: var(--unexplained);
  box-shadow: inset 0 -2px 0 var(--unexplained);
}
.word.annotated_oov {
  background: var(--annotated-bg); color: var(--annotated);
  box-shadow: inset 0 -2px 0 var(--annotated);
}
.word.definition_method {
  background: var(--definition-bg); color: var(--definition);
  box-shadow: inset 0 -2px 0 var(--definition);
}
.word.guessing_target {
  background: var(--guessing-bg); color: var(--guessing);
  box-shadow: inset 0 -2px 0 var(--guessing);
}
.chips { margin-top: 16px; display: grid; gap: 10px; }
.chip-row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.chip-row h3 {
  margin: 0; width: 108px; font-size: 12px; color: var(--muted); font-weight: 650;
}
.chip {
  display: inline-flex; align-items: center; gap: 6px;
  border-radius: 999px; padding: 3px 8px 3px 10px; font-size: 13px;
}
.chip button {
  border: 0; background: transparent; cursor: pointer; color: inherit; padding: 0 2px;
}
.chip.unexplained_oov { background: var(--unexplained-bg); color: var(--unexplained); }
.chip.annotated_oov { background: var(--annotated-bg); color: var(--annotated); }
.chip.definition_method { background: var(--definition-bg); color: var(--definition); }
.chip.guessing_target { background: var(--guessing-bg); color: var(--guessing); }
.footer-row {
  display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap;
  margin-top: 16px; align-items: center;
}
.complete { display: flex; align-items: center; gap: 8px; font-weight: 650; }
.status { min-height: 20px; font-size: 13px; color: var(--muted); }
.warn { color: var(--unexplained); }
@media (max-width: 840px) {
  .layout { grid-template-columns: 1fr; }
  .sidebar { max-height: 28vh; border-right: 0; border-bottom: 1px solid var(--line); }
}
@media (prefers-reduced-motion: reduce) {
  * { transition: none !important; }
}
"""

JS = r"""
(function () {
  const LABEL_KINDS = JSON.parse(document.getElementById("label-kinds").textContent);
  const PACKET = JSON.parse(document.getElementById("packet-data").textContent);
  const KIND_LABELS = {
    unexplained_oov: "未解释超纲",
    annotated_oov: "中文注释",
    definition_method: "下定义方法",
    guessing_target: "猜词题目标"
  };
  const WORD_RE = /(?:(?:[A-Za-z]\.){2,}|[A-Za-zÀ-ÖØ-öø-ÿ]+(?:['’-][A-Za-zÀ-ÖØ-öø-ÿ]+)*)/g;
  const IDENTITY_KEYS = ["group", "paper_id", "group_id", "passage"];

  const state = {
    index: 0,
    mode: "paint",
    kind: "unexplained_oov",
    annotations: PACKET.items.map(emptyAnnotation),
    words: [],
    wordEls: [],
    dragging: false,
    dragStart: null,
    dragEnd: null,
    lastAnchor: 0,
    skipClick: false
  };

  const els = {
    list: document.getElementById("material-list"),
    passage: document.getElementById("passage"),
    chips: document.getElementById("chips"),
    complete: document.getElementById("complete"),
    counts: document.getElementById("progress-counts"),
    bar: document.getElementById("progress-bar"),
    groups: document.getElementById("progress-groups"),
    heading: document.getElementById("material-heading"),
    status: document.getElementById("status"),
    importFile: document.getElementById("import-file")
  };

  function emptyAnnotation() {
    const labels = {};
    LABEL_KINDS.forEach(function (kind) { labels[kind] = []; });
    return { complete: false, labels: labels };
  }

  function normalizeLabel(text) {
    return String(text || "").trim().replace(/\s+/g, " ");
  }

  function normKey(text) {
    return normalizeLabel(text).toLowerCase();
  }

  function identityOf(item) {
    return IDENTITY_KEYS.map(function (key) { return String(item[key] || ""); }).join("\t");
  }

  function fingerprint() {
    return PACKET.items.map(identityOf).join("|");
  }

  function storageKey() {
    return "gk-annot-v2:" + fingerprint();
  }

  function tokenize(text) {
    const words = [];
    WORD_RE.lastIndex = 0;
    let match;
    while ((match = WORD_RE.exec(text))) {
      words.push({
        text: match[0],
        start: match.index,
        end: match.index + match[0].length
      });
    }
    return words;
  }

  function currentItem() { return PACKET.items[state.index]; }
  function currentAnn() { return state.annotations[state.index]; }

  function persist() {
    try {
      localStorage.setItem(storageKey(), JSON.stringify({
        fingerprint: fingerprint(),
        annotations: state.annotations,
        index: state.index
      }));
    } catch (err) {}
  }

  function restore() {
    try {
      const raw = localStorage.getItem(storageKey());
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (!saved || saved.fingerprint !== fingerprint()) return;
      if (Array.isArray(saved.annotations) && saved.annotations.length === PACKET.items.length) {
        state.annotations = saved.annotations.map(function (item) {
          const next = emptyAnnotation();
          next.complete = !!item.complete;
          LABEL_KINDS.forEach(function (kind) {
            const values = (item.labels && item.labels[kind]) || [];
            next.labels[kind] = values.filter(function (word) {
              return typeof word === "string" && normalizeLabel(word);
            }).map(normalizeLabel);
          });
          return next;
        });
      }
      if (Number.isInteger(saved.index) && saved.index >= 0 && saved.index < PACKET.items.length) {
        state.index = saved.index;
      }
    } catch (err) {}
  }

  function findRanges(words, text, label) {
    const target = normKey(label);
    if (!target) return [];
    const out = [];
    for (let i = 0; i < words.length; i += 1) {
      for (let j = i; j < words.length; j += 1) {
        const piece = normKey(text.slice(words[i].start, words[j].end));
        if (piece === target) out.push({ i: i, j: j });
        else if (piece.length > target.length) break;
      }
    }
    return out;
  }

  function allCovers(words, text, annotation) {
    const found = [];
    LABEL_KINDS.forEach(function (kind) {
      annotation.labels[kind].forEach(function (label) {
        findRanges(words, text, label).forEach(function (range) {
          found.push({
            kind: kind,
            text: label,
            i: range.i,
            j: range.j,
            len: range.j - range.i
          });
        });
      });
    });
    found.sort(function (a, b) { return b.len - a.len; });
    return found;
  }

  function coveringAt(index) {
    return allCovers(state.words, currentItem().text, currentAnn()).find(function (cover) {
      return cover.i <= index && index <= cover.j;
    }) || null;
  }

  function removeLabel(kind, text) {
    const key = normKey(text);
    currentAnn().labels[kind] = currentAnn().labels[kind].filter(function (word) {
      return normKey(word) !== key;
    });
  }

  function addLabel(kind, text) {
    const label = normalizeLabel(text);
    if (!label || LABEL_KINDS.indexOf(kind) < 0) return;
    const key = normKey(label);
    LABEL_KINDS.forEach(function (other) {
      currentAnn().labels[other] = currentAnn().labels[other].filter(function (word) {
        return normKey(word) !== key;
      });
    });
    currentAnn().labels[kind].push(label);
  }

  function spanText(i, j) {
    const lo = Math.min(i, j);
    const hi = Math.max(i, j);
    return normalizeLabel(currentItem().text.slice(state.words[lo].start, state.words[hi].end));
  }

  function paintRange(i, j) {
    if (!state.words.length) return;
    const start = Math.min(i, j);
    const end = Math.max(i, j);
    const label = spanText(start, end);
    if (state.kind === "erase") {
      allCovers(state.words, currentItem().text, currentAnn()).forEach(function (cover) {
        if (cover.j >= start && cover.i <= end) removeLabel(cover.kind, cover.text);
      });
      changed();
      return;
    }
    if (state.mode === "cycle" && start === end) {
      cycleAt(start);
      return;
    }
    const kind = state.kind || "guessing_target";
    if (start === end) {
      const cover = coveringAt(start);
      if (cover && cover.kind === kind && normKey(cover.text) === normKey(label)) {
        removeLabel(kind, label);
        changed();
        return;
      }
    }
    addLabel(kind, label);
    changed();
  }

  function cycleAt(index) {
    const cover = coveringAt(index);
    if (!cover) {
      addLabel(LABEL_KINDS[0], spanText(index, index));
      changed();
      return;
    }
    const next = LABEL_KINDS.indexOf(cover.kind) + 1;
    if (next >= LABEL_KINDS.length) removeLabel(cover.kind, cover.text);
    else addLabel(LABEL_KINDS[next], cover.text);
    changed();
  }

  function buildExportPayload() {
    return {
      schema_version: 2,
      instructions: "Fill all four arrays and change every status to complete before freeze.",
      assignments: PACKET.items.map(function (item, index) {
        const annotation = state.annotations[index];
        const labels = {};
        LABEL_KINDS.forEach(function (kind) {
          const seen = {};
          labels[kind] = [];
          (annotation.labels[kind] || []).forEach(function (raw) {
            const text = normalizeLabel(raw);
            const key = normKey(text);
            if (!text || seen[key]) return;
            seen[key] = true;
            labels[kind].push(text);
          });
        });
        return {
          group: item.group,
          paper_id: item.paper_id,
          group_id: item.group_id,
          passage: item.passage,
          status: annotation.complete ? "complete" : "draft",
          labels: labels
        };
      })
    };
  }

  function setStatus(message, warn) {
    els.status.textContent = message || "";
    els.status.className = "status" + (warn ? " warn" : "");
  }

  function downloadExport() {
    const payload = buildExportPayload();
    const incomplete = payload.assignments.filter(function (item) {
      return item.status !== "complete";
    }).length;
    const blob = new Blob([JSON.stringify(payload, null, 2) + "\n"], {
      type: "application/json"
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "teacher-labels.json";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    if (incomplete) {
      setStatus("已导出，但仍有 " + incomplete + " 篇未勾选完成。freeze 要求该批次全部 status=complete。", true);
    } else {
      setStatus("已导出 teacher-labels.json，可直接交给 stress_gate.py freeze。");
    }
  }

  function applyImported(payload) {
    const byId = {};
    ((payload && payload.assignments) || []).forEach(function (item) {
      byId[identityOf(item)] = item;
    });
    let matched = 0;
    PACKET.items.forEach(function (item, index) {
      const incoming = byId[identityOf(item)];
      if (!incoming) return;
      matched += 1;
      const next = emptyAnnotation();
      next.complete = incoming.status === "complete";
      const incomingLabels = incoming.labels || {};
      LABEL_KINDS.forEach(function (kind) {
        const values = incomingLabels[kind];
        if (!Array.isArray(values)) return;
        const seen = {};
        next.labels[kind] = [];
        values.forEach(function (raw) {
          if (typeof raw !== "string") return;
          const text = normalizeLabel(raw);
          const key = normKey(text);
          if (!text || seen[key]) return;
          seen[key] = true;
          next.labels[kind].push(text);
        });
      });
      state.annotations[index] = next;
    });
    return matched;
  }

  function changed() {
    persist();
    render();
  }

  function progressSnapshot() {
    const groups = {};
    PACKET.items.forEach(function (item, index) {
      if (!groups[item.group]) groups[item.group] = { total: 0, done: 0 };
      groups[item.group].total += 1;
      if (state.annotations[index].complete) groups[item.group].done += 1;
    });
    const done = state.annotations.filter(function (item) { return item.complete; }).length;
    return { done: done, total: PACKET.items.length, groups: groups };
  }

  function renderProgress() {
    const snap = progressSnapshot();
    els.counts.textContent = "总进度 " + snap.done + " / " + snap.total + " 篇完成";
    els.bar.style.width = (snap.total ? (100 * snap.done / snap.total) : 0) + "%";
    els.groups.textContent = Object.keys(snap.groups).map(function (group) {
      const row = snap.groups[group];
      return group + " " + row.done + "/" + row.total;
    }).join(" · ");
  }

  function renderSidebar() {
    els.list.innerHTML = "";
    PACKET.items.forEach(function (item, index) {
      const annotation = state.annotations[index];
      const labeled = LABEL_KINDS.some(function (kind) {
        return annotation.labels[kind].length > 0;
      });
      const button = document.createElement("button");
      button.type = "button";
      button.className = "side-item" + (index === state.index ? " active" : "");
      const dot = document.createElement("span");
      dot.className = "dot" + (annotation.complete ? " done" : labeled ? " has" : "");
      const body = document.createElement("span");
      const meta = document.createElement("div");
      meta.className = "side-meta";
      meta.textContent = item.group + " · " + item.passage +
        (annotation.complete ? " · 已完成" : labeled ? " · 标注中" : " · 未开始");
      const title = document.createElement("div");
      title.className = "side-title";
      title.textContent = item.paper_id;
      body.appendChild(meta);
      body.appendChild(title);
      button.appendChild(dot);
      button.appendChild(body);
      button.addEventListener("click", function () {
        state.index = index;
        persist();
        render();
      });
      els.list.appendChild(button);
    });
  }

  function tokenKind(index) {
    const cover = coveringAt(index);
    return cover ? cover.kind : "";
  }

  function updateDragHighlight() {
    if (!state.wordEls.length) return;
    const dragging = state.dragging && state.dragStart !== null && state.dragEnd !== null;
    const lo = dragging ? Math.min(state.dragStart, state.dragEnd) : -1;
    const hi = dragging ? Math.max(state.dragStart, state.dragEnd) : -1;
    state.wordEls.forEach(function (el, index) {
      el.classList.toggle("drag", dragging && index >= lo && index <= hi);
    });
  }

  function renderPassage() {
    const item = currentItem();
    state.words = tokenize(item.text);
    state.wordEls = [];
    els.heading.textContent = item.group + " / " + item.paper_id + " / " + item.passage;
    els.passage.innerHTML = "";
    let cursor = 0;
    state.words.forEach(function (word, index) {
      if (word.start > cursor) {
        els.passage.appendChild(document.createTextNode(item.text.slice(cursor, word.start)));
      }
      const span = document.createElement("span");
      span.className = "word";
      const kind = tokenKind(index);
      if (kind) span.classList.add(kind);
      span.textContent = word.text;
      span.dataset.index = String(index);
      span.addEventListener("mousedown", onWordMouseDown);
      span.addEventListener("mouseenter", onWordMouseEnter);
      els.passage.appendChild(span);
      state.wordEls.push(span);
      cursor = word.end;
    });
    if (cursor < item.text.length) {
      els.passage.appendChild(document.createTextNode(item.text.slice(cursor)));
    }
  }

  function onWordMouseDown(event) {
    const index = Number(event.currentTarget.dataset.index);
    if (event.shiftKey) {
      event.preventDefault();
      state.skipClick = true;
      paintRange(state.lastAnchor, index);
      return;
    }
    event.preventDefault();
    state.dragging = true;
    state.dragStart = index;
    state.dragEnd = index;
    state.lastAnchor = index;
    updateDragHighlight();
  }

  function onWordMouseEnter(event) {
    if (!state.dragging) return;
    state.dragEnd = Number(event.currentTarget.dataset.index);
    updateDragHighlight();
  }

  function renderChips() {
    els.chips.innerHTML = "";
    const annotation = currentAnn();
    LABEL_KINDS.forEach(function (kind) {
      const row = document.createElement("div");
      row.className = "chip-row";
      const title = document.createElement("h3");
      title.textContent = KIND_LABELS[kind];
      row.appendChild(title);
      const words = annotation.labels[kind];
      if (!words.length) {
        const empty = document.createElement("span");
        empty.className = "side-meta";
        empty.textContent = "无";
        row.appendChild(empty);
      }
      words.forEach(function (word) {
        const chip = document.createElement("span");
        chip.className = "chip " + kind;
        chip.appendChild(document.createTextNode(word));
        const close = document.createElement("button");
        close.type = "button";
        close.setAttribute("aria-label", "移除");
        close.textContent = "×";
        close.addEventListener("click", function () {
          removeLabel(kind, word);
          changed();
        });
        chip.appendChild(close);
        row.appendChild(chip);
      });
      els.chips.appendChild(row);
    });
    els.complete.checked = !!annotation.complete;
  }

  function renderPalette() {
    document.querySelectorAll("[data-kind]").forEach(function (button) {
      const kind = button.getAttribute("data-kind");
      button.classList.toggle("active", state.mode === "paint" && state.kind === kind);
    });
    document.querySelectorAll("[data-mode]").forEach(function (button) {
      button.classList.toggle("active", state.mode === button.getAttribute("data-mode"));
    });
  }

  function render() {
    renderProgress();
    renderSidebar();
    renderPassage();
    renderChips();
    renderPalette();
  }

  function finishDrag() {
    if (!state.dragging) return;
    const start = state.dragStart;
    const end = state.dragEnd;
    state.dragging = false;
    state.dragStart = null;
    state.dragEnd = null;
    updateDragHighlight();
    if (start === null || end === null) return;
    paintRange(start, end);
  }

  function bind() {
    document.addEventListener("mouseup", finishDrag);
    document.getElementById("export-btn").addEventListener("click", downloadExport);
    document.getElementById("import-btn").addEventListener("click", function () {
      els.importFile.click();
    });
    els.importFile.addEventListener("change", function () {
      const file = els.importFile.files && els.importFile.files[0];
      els.importFile.value = "";
      if (!file) return;
      const reader = new FileReader();
      reader.onload = function () {
        try {
          const payload = JSON.parse(String(reader.result || ""));
          const matched = applyImported(payload);
          persist();
          render();
          if (!matched) setStatus("导入文件没有与当前材料匹配的 assignments。", true);
          else setStatus("已导入 " + matched + " 篇标签，可继续标注。");
        } catch (err) {
          setStatus("无法解析该 JSON。", true);
        }
      };
      reader.readAsText(file, "UTF-8");
    });
    document.querySelectorAll("[data-kind]").forEach(function (button) {
      button.addEventListener("click", function () {
        state.mode = "paint";
        state.kind = button.getAttribute("data-kind");
        renderPalette();
      });
    });
    document.querySelectorAll("[data-mode]").forEach(function (button) {
      button.addEventListener("click", function () {
        state.mode = button.getAttribute("data-mode");
        if (state.mode === "cycle") state.kind = "";
        if (state.mode === "paint" && !state.kind) state.kind = "unexplained_oov";
        renderPalette();
      });
    });
    els.complete.addEventListener("change", function () {
      currentAnn().complete = els.complete.checked;
      changed();
    });
    document.getElementById("clear-btn").addEventListener("click", function () {
      if (!window.confirm("清除本篇全部四类标注？")) return;
      state.annotations[state.index] = emptyAnnotation();
      changed();
    });
    document.addEventListener("keydown", function (event) {
      const tag = event.target && event.target.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (event.key === "1") { state.mode = "paint"; state.kind = "unexplained_oov"; renderPalette(); }
      if (event.key === "2") { state.mode = "paint"; state.kind = "annotated_oov"; renderPalette(); }
      if (event.key === "3") { state.mode = "paint"; state.kind = "definition_method"; renderPalette(); }
      if (event.key === "4") { state.mode = "paint"; state.kind = "guessing_target"; renderPalette(); }
      if (event.key === "0") { state.mode = "paint"; state.kind = "erase"; renderPalette(); }
      if (event.key === "c" || event.key === "C") { state.mode = "cycle"; state.kind = ""; renderPalette(); }
    });
  }

  restore();
  bind();
  render();
})();
"""


def render_html(packet: dict) -> str:
    packet = validate_packet(packet)
    built = date.today().isoformat()
    return f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>高考英语词汇教师标注</title>
<style>
{CSS}
</style>
</head>
<body>
<header class="topbar">
  <div class="brand">
    <h1>高考英语词汇教师标注</h1>
    <p>离线点选 · 数据不离开本机 · {built}</p>
  </div>
  <div class="progress">
    <strong id="progress-counts">总进度 0 / 0 篇完成</strong>
    <div class="bar"><span id="progress-bar"></span></div>
    <div class="side-meta" id="progress-groups"></div>
  </div>
  <div class="actions">
    <button class="btn" type="button" id="import-btn">导入已有标签</button>
    <button class="btn primary" type="button" id="export-btn">导出标签JSON</button>
    <input id="import-file" type="file" accept="application/json,.json" hidden>
  </div>
</header>
<div class="layout">
  <aside class="sidebar" id="material-list" aria-label="材料列表"></aside>
  <main class="main">
    <section class="panel">
      <div class="help">
        <strong>操作说明</strong>
        <ol>
          <li>先点选颜色类别，再点击单词；再点同一词可取消。快捷键 1–4 选类，0 橡皮。</li>
          <li>短语（如 <code>a dab hand</code>）：按住鼠标从首词拖到末词，或按住 Shift 点击首尾词。猜词目标请先选紫色再拖选。</li>
          <li>也可改用「点词循环」：单击在四类与无标注之间轮换。快捷键 C。</li>
          <li>每篇勾选「本篇完成」。导出 JSON 可直接交给 <code>stress_gate.py freeze --labels</code>；未完成篇次的 <code>status</code> 为 <code>draft</code>，冻结会被拒绝。</li>
          <li>「导入已有标签」用于断点续标。本页无任何网络请求。</li>
        </ol>
      </div>
      <div class="palette" role="toolbar" aria-label="标注类别">
        <button class="kind" type="button" data-kind="unexplained_oov"><span class="swatch unexplained_oov"></span>未解释超纲</button>
        <button class="kind" type="button" data-kind="annotated_oov"><span class="swatch annotated_oov"></span>中文注释</button>
        <button class="kind" type="button" data-kind="definition_method"><span class="swatch definition_method"></span>下定义方法</button>
        <button class="kind" type="button" data-kind="guessing_target"><span class="swatch guessing_target"></span>猜词题目标</button>
        <button class="tool" type="button" data-kind="erase">橡皮</button>
        <button class="tool" type="button" data-mode="cycle">点词循环</button>
      </div>
      <h2 id="material-heading"></h2>
      <div class="passage" id="passage"></div>
      <div class="chips" id="chips"></div>
      <div class="footer-row">
        <label class="complete"><input type="checkbox" id="complete"> 本篇完成</label>
        <button class="btn" type="button" id="clear-btn">清除本篇标注</button>
      </div>
      <p class="status" id="status"></p>
    </section>
  </main>
</div>
<script type="application/json" id="label-kinds">{embed_json(list(LABEL_KINDS))}</script>
<script type="application/json" id="packet-data">{embed_json(packet)}</script>
<script>
{JS}
</script>
</body>
</html>
"""


if __name__ == "__main__":
    raise SystemExit(main())
