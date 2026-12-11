import { exportToPptx } from 'dom-to-pptx';
window.__blank = async (root) => {
  const nb = '&nbsp;'.repeat(14);
  root.innerHTML = `<div class="slide" style="font-size:26px;font-family:'Times New Roman'">
  <p>1. inline-block border: buying extra <span style="display:inline-block;min-width:130px;border-bottom:2px solid #000;height:1em"></span> (benefit)</p>
  <p>2. u + nbsp: buying extra <u>${nb}</u> (benefit)</p>
  <p>3. underline span + nbsp: buying extra <span style="text-decoration:underline">${nb}</span> (benefit)</p>
  <p>4. underscores: buying extra ______________ (benefit)</p>
  <p>5. u + ideographic spaces: buying extra <u>　　　　　</u> (benefit)</p>
  <p>6. u + en spaces in nbsp + zero-width end: buying extra <u>${nb}​</u> (benefit)</p>
  <p>7. border span with nbsp text: buying extra <span style="border-bottom:2px solid #000">${nb}</span> (benefit)</p>
  </div>`;
  const blob = await exportToPptx([...root.querySelectorAll('.slide')], { skipDownload: true, autoEmbedFonts: false });
  const buf = new Uint8Array(await blob.arrayBuffer()); let s=''; for (let i=0;i<buf.length;i+=0x8000) s+=String.fromCharCode.apply(null, buf.subarray(i,i+0x8000)); return btoa(s);
};
