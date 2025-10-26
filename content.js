// content.js — delegated click + latest-substring, robust across tags
(() => {
  // ------ small logger ------
  const log = (...a) => console.debug('[Jumper]', ...a);

  // ------ scroller helpers ------
  function getScroller() {
    const docScroller = document.scrollingElement || document.documentElement;
    const cands = ['main','[data-testid="conversation"]','[data-scrollbar="true"]','.overflow-y-auto','.overflow-auto'];
    for (const sel of cands) {
      const el = document.querySelector(sel);
      if (el && /(auto|scroll)/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight) return el;
    }
    return docScroller;
  }
  function scrollToY(scroller, y) {
    (scroller === (document.scrollingElement || document.documentElement))
      ? window.scrollTo({ top: y, behavior: 'smooth' })
      : scroller.scrollTo({ top: y, behavior: 'smooth' });
  }
  function currentY(scroller) {
    return scroller === (document.scrollingElement || document.documentElement)
      ? window.scrollY
      : scroller.scrollTop;
  }

  // ------ selectors ------
  // Your exact reply-box class chain (note the escaped dot in gap-1.5)
  const REPLY_BOX_STRICT =
    'div.text-token-text-tertiary.mx-2.mb-1.flex.items-start.gap-1\\.5.text-sm.font-normal.mt-1.justify-end';
  // Fallback if strict one isn’t present in an A/B variant
  const REPLY_BOX_FALLBACK = 'div.text-token-text-tertiary';
  const CONTENT_BLOCKS = '.text-message .markdown, .markdown, [data-message-content]';

  // ------ back stack ------
  const STACK_KEY = 'cgptInlineJump:delegated';
  const stack = {
    get() { try { return JSON.parse(sessionStorage.getItem(STACK_KEY) || '[]'); } catch { return []; } },
    set(v){ sessionStorage.setItem(STACK_KEY, JSON.stringify(v)); updateBackPill(); },
    push(entry){ const a = this.get(); a.push(entry); this.set(a); },
    pop(){ const a = this.get(); const v = a.pop(); this.set(a); return v; },
    size(){ return this.get().length; }
  };

  // ------ back pill ------
  let backPill;
  function mountBackPill() {
    if (backPill) return;
    backPill = document.createElement('button');
    backPill.textContent = 'Back';
    backPill.className = 'cgpt-jump-back';
    Object.assign(backPill.style, {
      position:'fixed',bottom:'16px',right:'16px',zIndex:'9999',
      borderRadius:'999px',padding:'8px 12px',border:'1px solid rgba(0,0,0,.12)',
      background:'rgba(255,255,255,.95)',boxShadow:'0 6px 18px rgba(0,0,0,.08)',
      cursor:'pointer',display:'none'
    });
    backPill.addEventListener('click', () => {
      const entry = stack.pop();
      if (!entry) return;
      const s = document.querySelector(entry.scrollerSelector) || getScroller();
      scrollToY(s, entry.y);
    });
    document.body.appendChild(backPill);
    updateBackPill();
  }
  function updateBackPill(){ if (backPill) backPill.style.display = stack.size()>0 ? 'inline-flex' : 'none'; }

  // ------ utilities ------
  function extractQueryFromReplyBox(box){
    const p = box.querySelector('p.line-clamp-3');
    const text = (p?.textContent || '').trim();
    return text.length > 400 ? text.slice(0,400) : text;
  }

  // Build stream across tags (<strong>, <em>, <br> etc.)
  function buildTextStream(root){
    const parts=[]; let stream=''; let offset=0;
    (function walk(n){
      if (!n) return;
      if (n.nodeType===Node.ELEMENT_NODE){
        const el=n;
        const cs=getComputedStyle(el);
        if (cs.display==='none'||cs.visibility==='hidden') return;
        if (el.tagName==='BR'){ stream+=' '; offset+=1; return; }
        for (const c of el.childNodes) walk(c);
        return;
      }
      if (n.nodeType===Node.TEXT_NODE){
        const parent=n.parentElement; if(!parent) return;
        const cs=getComputedStyle(parent);
        if (cs.display==='none'||cs.visibility==='hidden') return;
        const t=n.nodeValue||''; if(!t.trim()) return;
        const start=offset, end=start+t.length;
        parts.push({node:n,text:t,start,end});
        stream+=t; offset=end;
      }
    })(root);
    return {stream,parts};
  }
  function rangeFromStream(parts,start,end){
    let sNode=null,sOff=0,eNode=null,eOff=0;
    for (const seg of parts){
      if (!sNode && start>=seg.start && start<=seg.end){ sNode=seg.node; sOff=start-seg.start; }
      if (!eNode && end  >=seg.start && end  <=seg.end){ eNode=seg.node; eOff=end  -seg.start; }
      if (sNode && eNode) break;
    }
    if (!eNode && parts.length){ const last=parts[parts.length-1]; eNode=last.node; eOff=last.text.length; }
    if (sNode && eNode){ const r=document.createRange(); r.setStart(sNode,sOff); r.setEnd(eNode,eOff); return r; }
    return null;
  }
  function findLatestInContainer(container, query){
    const {stream,parts}=buildTextStream(container);
    if (!stream || !query) return null;

    // exact latest
    let idx=stream.lastIndexOf(query);
    if (idx!==-1) return rangeFromStream(parts, idx, idx+query.length);

    // whitespace-insensitive fallback
    const norm=s=>s.replace(/\s+/g,' ').trim();
    const sLoose=norm(stream), qLoose=norm(query);
    const iLoose=sLoose.lastIndexOf(qLoose);
    if (iLoose===-1) return null;

    // map loose offset back to raw (simple walk)
    let rawStart=0, seen=0;
    for (let i=0;i<stream.length;i++){
      const ch=stream[i];
      const add = /\s/.test(ch) ? (seen===0 || sLoose[seen-1]===' ' ? 0 : 1) : 1;
      if (seen+add>iLoose){ rawStart=i; break; }
      seen+=add;
    }
    let rawEnd=rawStart, need=qLoose.length;
    for (let i=rawStart;i<stream.length && need>0;i++){
      const ch=stream[i];
      const add = /\s/.test(ch) ? (sLoose[Math.max(0, (qLoose.length-need-1))]===' ' ? 0 : 1) : 1;
      need-=add; rawEnd=i+1;
    }
    return rangeFromStream(parts, rawStart, rawEnd);
  }
  function highlight(range){
    try{
      const span=document.createElement('span');
      span.className='cgpt-jump-highlight';
      range.surroundContents(span);
      setTimeout(()=>{ try{
        const p=span.parentNode; while(span.firstChild) p.insertBefore(span.firstChild, span); p.removeChild(span);
      }catch{} }, 2200);
    }catch(err){
      log('highlight failed (non-surroundable range?)', err);
    }
  }

  // ------ event delegation: one listener for the whole page ------
  function onClick(e){
    try{
      const strict = e.target.closest(REPLY_BOX_STRICT);
      const box = strict || e.target.closest(REPLY_BOX_FALLBACK);
      if (!box) return;                 // not our target
      // prevent double-firing if inner child also triggers
      if (box.__jumperHandledAt === e.timeStamp) return;
      box.__jumperHandledAt = e.timeStamp;

      log('reply box clicked');

      // save scroll pos for Back
      const scroller=getScroller();
      const scSel = scroller === (document.scrollingElement || document.documentElement)
        ? 'html' : (scroller.id ? `#${CSS.escape(scroller.id)}` : 'html');
      stack.push({ scrollerSelector: scSel, y: currentY(scroller), t: Date.now() });
      updateBackPill();

      // extract query from the preview <p>
      const query = extractQueryFromReplyBox(box);
      if (!query){ log('empty snippet from reply box'); return; }

      // search newest-to-oldest content blocks
      const blocks = Array.from(document.querySelectorAll(CONTENT_BLOCKS));
      let matchedRange=null;
      for (let i=blocks.length-1; i>=0; i--){
        matchedRange = findLatestInContainer(blocks[i], query);
        if (matchedRange) { log('matched in block', i); break; }
      }
      if (!matchedRange){ log('no match found for snippet'); return; }

      // scroll to range start and highlight
      const s = getScroller();
      const marker = document.createElement('span');
      matchedRange.insertNode(marker);
      const top = marker.getBoundingClientRect().top + currentY(s);
      marker.remove();
      scrollToY(s, Math.max(0, top - window.innerHeight * 0.4));
      highlight(matchedRange);
    }catch(err){
      log('click handler error', err);
    }
  }

  // ------ init ------
  function start(){
    mountBackPill();
    // Make reply boxes feel clickable even if CSS changes
    const style = document.createElement('style');
    style.textContent = `${REPLY_BOX_STRICT}, ${REPLY_BOX_FALLBACK}{ cursor:pointer !important; }`;
    document.documentElement.appendChild(style);

    // Delegate the click from the top in capture phase so UI can’t swallow it
    document.addEventListener('click', onClick, true);
    log('delegated listener attached');
  }

  if (document.readyState === 'loading'){
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
