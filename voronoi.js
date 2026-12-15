'use strict';
const Voronoi = (() => {
  // Normalized landscape and portrait sites, then weight in % of short side.
  const layout = {
    LT:[.09,.11,.12,.08,14], LB:[.29,.12,.37,.08,7],
    RB:[.71,.10,.63,.08,7], RT:[.91,.09,.88,.08,14],
    LeftStick:[.15,.49,.22,.42,22], Dpad:[.365,.72,.23,.75,19],
    L3:[.13,.91,.22,.94,3], View:[.426,.13,.31,.22,2],
    Guide:[.5,.13,.5,.22,2], Menu:[.574,.13,.69,.22,2],
    Y:[.83,.34,.76,.35,11], X:[.735,.53,.56,.46,11],
    B:[.935,.53,.91,.46,11], A:[.835,.73,.75,.57,11],
    RightStick:[.60,.74,.74,.75,22], R3:[.91,.92,.76,.94,3]
  };
  const targets = ['LeftStick','Dpad','L3','LT','LB','A','B','X','Y','RightStick','R3','RT','RB'];
  const labels = {LeftStick:'左摇杆',RightStick:'右摇杆',Dpad:'十字键'};
  function prompt(step) {
    const target = targets[Math.floor((step-1)/2)];
    return {step,total:26,target,label:labels[target] || target+' 键',round:1+(step-1)%2,rounds:2};
  }
  const clamp = (n,min,max)=>Math.max(min,Math.min(n,max));
  function sites(width,height,saved) {
    const short = Math.min(width,height), offset = width>=height ? 0 : 2;
    const gap = Math.min(46,short*.135);
    const seeds = Object.entries(layout).map(([id,v])=>{
      const p = targets.includes(id) && saved?.[id];
      const valid = Array.isArray(p) && p.length===2 && p.every(Number.isFinite);
      return {id,x:valid?clamp(p[0]*width,gap*.6,width-gap*.6):width*v[offset],
        y:valid?clamp(p[1]*height,gap*.6,height-gap*.6):height*v[offset+1],w:v[4]*short/100};
    });
    // Keep system keys fixed. Resolve collisions by choosing the nearest free point.
    const used = seeds.filter(s=>!targets.includes(s.id));
    for (const s of seeds) {
      if (used.includes(s)) continue;
      const free = (x,y)=>used.every(t=>Math.hypot(t.x-x,t.y-y)>=gap);
      if (!free(s.x,s.y)) {
        let best = Infinity, point;
        for (let x=gap*.6;x<width-gap*.5;x+=gap/4)
          for (let y=gap*.6;y<height-gap*.5;y+=gap/4) {
            const d = Math.hypot(s.x-x,s.y-y);
            if (d<best && free(x,y)) { best=d; point={x,y}; }
          }
        Object.assign(s,point);
      }
      used.push(s);
    }
    // Bound the power bias locally so every site retains a disc around itself.
    for (const s of seeds) for (const t of seeds) if (s!==t)
      s.w = Math.min(s.w,.71*Math.hypot(s.x-t.x,s.y-t.y));
    return seeds;
  }
  function clip(poly,a,b,c) {
    const out = [];
    let prev = poly.at(-1), d;
    if (prev) d = a*prev[0]+b*prev[1]-c;
    for (const p of poly) {
      const e = a*p[0]+b*p[1]-c;
      if ((d>0 && e<0)||(d<0 && e>0)) {
        const f = d/(d-e);
        out.push([prev[0]+f*(p[0]-prev[0]),prev[1]+f*(p[1]-prev[1])]);
      }
      if (e<=0) out.push(p);
      prev=p; d=e;
    }
    return out;
  }
  function diagram(width,height,seeds=sites(width,height)) {
    const norm = s=>s.x*s.x+s.y*s.y-s.w*s.w;
    const cells = seeds.map(s=>{
      let points = [[0,0],[width,0],[width,height],[0,height]];
      for (const t of seeds) if (s!==t)
        points=clip(points,2*(t.x-s.x),2*(t.y-s.y),norm(t)-norm(s));
      return {...s,points};
    });
    function pickCell(x,y) {
      if (x<0 || y<0 || x>width || y>height) return null;
      let best=Infinity, hit=null;
      for (const s of cells) {
        const d=(x-s.x)**2+(y-s.y)**2-s.w**2;
        if (d<best) { best=d; hit=s; }
      }
      return hit;
    }
    return {cells,pickCell};
  }
  function trigger(mode,r,dy,travel,min=12,max=26) {
    if (mode==='full') return 1;
    if (mode==='area' && Number.isFinite(r) && r>1.5 && max>min)
      return .28+.72*clamp((r-min)/(max-min),0,1);
    return clamp(1-Math.max(0,dy-4)/travel,0,1);
  }
  return {sites,diagram,targets,prompt,trigger};
})();
if (typeof module!=='undefined') module.exports=Voronoi;
