// 路线一补丁：给每页最后 k 个形状加「点击出现」（淡入），并用 DEFLATE 重新压缩。浏览器和 Node 都能跑。
import JSZip from 'jszip';
function timingXml(groups) {
  // groups: [[spid, spid…], …]，每组一次点击；组内第一个 clickEffect，其余 withEffect 同时出现
  let id = 2;
  const eff = (sp, kind) => { const c = ++id, d = ++id, e = ++id;
    return `<p:par><p:cTn id="${c}" presetID="10" presetClass="entr" presetSubtype="0" fill="hold" grpId="0" nodeType="${kind}"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst><p:set><p:cBhvr><p:cTn id="${d}" dur="1" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn><p:tgtEl><p:spTgt spid="${sp}"/></p:tgtEl><p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set><p:animEffect transition="in" filter="fade"><p:cBhvr><p:cTn id="${e}" dur="500"/><p:tgtEl><p:spTgt spid="${sp}"/></p:tgtEl></p:cBhvr></p:animEffect></p:childTnLst></p:cTn></p:par>`; };
  const pars = groups.map((g) => { const a = ++id, b = ++id;
    return `<p:par><p:cTn id="${a}" fill="hold"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst><p:childTnLst><p:par><p:cTn id="${b}" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst>${g.map((sp, i) => eff(sp, i === 0 ? 'clickEffect' : 'withEffect')).join('')}</p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par>`; }).join('');
  const all = groups.flat();
  return `<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>${pars}</p:childTnLst></p:cTn><p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst><p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq></p:childTnLst></p:cTn></p:par></p:tnLst><p:bldLst>${all.map((sp) => `<p:bldP spid="${sp}" grpId="0" animBg="1"/>`).join('')}</p:bldLst></p:timing>`;
}
export async function patchPptx(input, reveals) {
  const zip = await JSZip.loadAsync(input);
  for (let i = 0; i < reveals.length; i++) {
    const sizes = reveals[i]; if (!sizes || !sizes.length) continue; const k = sizes.reduce((x, y) => x + y, 0);
    const f = `ppt/slides/slide${i + 1}.xml`; let xml = await zip.file(f).async('string');
    // spTree 里顶层形状按元素顺序出现；取最后 k 个的 id
    const tree = xml.slice(xml.indexOf('<p:spTree>'), xml.lastIndexOf('</p:spTree>'));
    const ids = [...tree.matchAll(/<p:(?:sp|pic|graphicFrame|cxnSp)>\s*<p:nv\w+>\s*<p:cNvPr id="(\d+)"/g)].map((m) => m[1]);
    const tail = ids.slice(-k); const groups = []; let o = 0; for (const n of sizes) { groups.push(tail.slice(o, o + n)); o += n; }
    xml = xml.includes('<p:extLst>') && xml.lastIndexOf('<p:extLst>') > xml.lastIndexOf('</p:cSld>') ? xml.replace(/(<p:extLst>(?![\s\S]*<p:extLst>))/, timingXml(groups) + '$1') : xml.replace('</p:sld>', timingXml(groups) + '</p:sld>');
    zip.file(f, xml);
  }
  return zip.generateAsync({ type: typeof Blob !== 'undefined' && input instanceof Blob ? 'blob' : 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}
