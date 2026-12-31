"""新义项自动挂起的纯函数（不依赖 numpy，verify 直接跑）。"""
import collections

ENOUGH = 9  # 少于 9 条样本的义项凑不满近邻票（neighbor.py K - 1）


def sense_holds(entries, meta, seen, moves=()):
    """新义项自动挂起（指导验收 12-21）：样本为 0 的新义项谁都投不出来，规则 D 也看不见（unlike「相比之下」全判成「不同于」）。
    seen：样本库旁的已见义项表 {entryId: [senseId]}。多义词条里有没见过、样本又不到 9 条的义项，整条不走近邻、交 Agent；
    攒够 9 条就记进表里、自动放回。撤下的义项（moves）不算。只有一个义项的词条直接记下，以后补了第二个义项才认得出是「一义变多义」。
    返回 (held {entryId: [新义项]}, onceSingle [entryId], added {entryId: [senseId]})。"""
    counts = collections.Counter(m['s'] for m in meta)
    held, once_single, added = {}, [], {}
    for entry_id, entry in entries.items():
        senses = [s['senseId'] for s in entry.get('senses') or [] if s['senseId'] not in moves]
        known = set(seen.get(entry_id) or [])
        fresh = [s for s in senses if s not in known]
        if not fresh:
            continue
        waiting = [] if len(senses) == 1 else [s for s in fresh if counts[s] < ENOUGH]
        ready = [s for s in fresh if s not in waiting]
        if ready:
            added[entry_id] = ready
        if waiting:
            held[entry_id] = waiting
            if len(known & set(senses)) == 1:
                once_single.append(entry_id)
    return held, once_single, added
