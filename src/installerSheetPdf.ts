import { degrees, rgb } from 'pdf-lib'
import type { PDFFont, PDFPage } from 'pdf-lib'
import { dimensionText, installerDrawing, PLAN_COLOURS } from './installerPlan.ts'
import type { InstallerDrawing, InstallerPlan, PlanMark } from './installerPlan.ts'
import type { Point, Settings } from './planner.ts'

const MM=72/25.4
const ink=(hex:string)=>rgb(parseInt(hex.slice(1,3),16)/255,parseInt(hex.slice(3,5),16)/255,parseInt(hex.slice(5,7),16)/255)
const safe=(s:string)=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[–—]/g,'-').replace(/[·•]/g,' / ').replace(/[‘’]/g,"'").replace(/[“”]/g,'"').replace(/\s/g,' ').replace(/[^\x20-\x7e°²±×®€]/g,'?')
type Box={x:number;y:number;w:number;h:number}
const overlaps=(a:Box,b:Box)=>a.x<b.x+b.w&&a.x+a.w>b.x&&a.y<b.y+b.h&&a.y+a.h>b.y

// Split long unbroken customer/project references too, using the embedded font.
function wrap(font:PDFFont,value:string,size:number,width:number){
  const lines:string[]=[];let line=''
  const fits=(s:string)=>font.widthOfTextAtSize(s,size*MM)<=width*MM
  for(const word of safe(value).trim().split(/ +/)){
    if(!word)continue
    if(line&&fits(`${line} ${word}`)){line+=` ${word}`;continue}
    if(line){lines.push(line);line=''}
    for(const c of word){if(line&&!fits(line+c)){lines.push(line);line=''}line+=c}
  }
  if(line)lines.push(line)
  return lines
}

function textBox(mark:Extract<PlanMark,{type:'text'}>,font:PDFFont):Box{
  const theta=(mark.angle??0)*Math.PI/180,w=font.widthOfTextAtSize(safe(mark.text),mark.size*MM)/MM+2,h=mark.size*1.5+2
  const width=Math.abs(Math.cos(theta))*w+Math.abs(Math.sin(theta))*h,height=Math.abs(Math.sin(theta))*w+Math.abs(Math.cos(theta))*h
  return {x:mark.at.x-width/2,y:mark.at.y-height/2,w:width,h:height}
}

function crossesBox(a:Point,b:Point,box:Box){
  let lo=0,hi=1
  for(const [start,delta,min,max] of [[a.x,b.x-a.x,box.x,box.x+box.w],[a.y,b.y-a.y,box.y,box.y+box.h]]){
    if(Math.abs(delta)<1e-8){if(start<min||start>max)return false;continue}
    const t1=(min-start)/delta,t2=(max-start)/delta
    lo=Math.max(lo,Math.min(t1,t2));hi=Math.min(hi,Math.max(t1,t2))
    if(lo>hi)return false
  }
  return true
}

/** PDF-only additions. The shared SVG scene and all model coordinates stay intact. */
export function installerSheetDrawing(model:InstallerPlan,width:number,height:number,font:PDFFont){
  const drawing=installerDrawing(model,width,height,3,false),marks=[...drawing.marks]
  const left=(width-model.width/drawing.scale)/2,top=(height-model.depth/drawing.scale)/2,right=width-left
  const project=(p:Point)=>({x:left+p.x/drawing.scale,y:top+p.y/drawing.scale})
  const line=(a:Point,b:Point,colour=PLAN_COLOURS.muted,width=.15)=>marks.push({type:'line',a,b,ink:{colour,width}})
  const label=(at:Point,text:string,size=2.4)=>marks.push({type:'text',at,text,size,colour:PLAN_COLOURS.ink,align:'center',background:true})
  const origin=project({x:0,y:0})
  // Positive Y follows the physical drawing axis (down the sheet).
  line({x:origin.x+5.6,y:origin.y-1},{x:origin.x+7,y:origin.y},PLAN_COLOURS.ink)
  line({x:origin.x+5.6,y:origin.y+1},{x:origin.x+7,y:origin.y},PLAN_COLOURS.ink)
  line({x:origin.x-1,y:origin.y+5.6},{x:origin.x,y:origin.y+7},PLAN_COLOURS.ink)
  line({x:origin.x+1,y:origin.y+5.6},{x:origin.x,y:origin.y+7},PLAN_COLOURS.ink)
  label({x:origin.x+10,y:origin.y-1},'X');label({x:origin.x-2,y:origin.y+10},'Y')

  const obstacles=marks.filter((m):m is Extract<PlanMark,{type:'text'}>=>m.type==='text').map(m=>textBox(m,font))
  const annotations:{kind:'joist'|'bearer'|'pedestal';box:Box;anchor:Point;leader:Point[];text:string}[]=[]
  const memberAnchors=(kind:'joist'|'bearer')=>model.members.filter(m=>m.kind===kind).flatMap(m=>[.2,.5,.8].map(t=>({point:project({x:m.a.x+(m.b.x-m.a.x)*t,y:m.a.y+(m.b.y-m.a.y)*t}),size:m.size})))
  for(const kind of ['joist','bearer','pedestal'] as const){
    const anchors=kind==='pedestal'?model.pedestals.map(p=>({point:project(p),size:p.diameter})):memberAnchors(kind)
    if(!anchors.length)continue
    let placed=false
    for(const side of kind==='bearer'?['right','left'] as const:['left','right'] as const){
      const space=side==='left'?left-28:width-right-28,labelWidth=Math.min(64,space)
      if(labelWidth<34)continue
      const x=side==='left'?left-24-labelWidth:right+24
      const candidates=[...anchors].sort((a,b)=>(side==='left'?a.point.x-b.point.x:b.point.x-a.point.x)||a.point.y-b.point.y).slice(0,32)
      for(const candidate of candidates){
        const value=kind==='joist'?`${candidate.size} mm Alu-Joists\nCentres max ${model.joistCentres} mm`:kind==='bearer'?`${candidate.size} mm Alu-Joist bearers`:`${model.pedestal}\n${candidate.size} mm diameter base`
        const lines=value.split('\n').flatMap(s=>wrap(font,s,2.65,labelWidth)),h=lines.length*3.8+2
        if(lines.length>4)continue
        for(const shift of [0,-18,18,-36,36]){
          const y=Math.max(3,Math.min(height-h-3,candidate.point.y-h/2+shift)),box={x:x-1,y,w:labelWidth+2,h}
          if(obstacles.some(b=>overlaps(box,b)))continue
          const end={x:side==='left'?x+labelWidth+1:x-1,y:y+h/2},elbow={x:side==='left'?left-20:right+20,y:end.y},leader=[candidate.point,elbow,end]
          if(obstacles.some(b=>crossesBox(leader[0],leader[1],b)||crossesBox(leader[1],leader[2],b)))continue
          if(annotations.some(a=>a.leader.some((p,i)=>i>0&&crossesBox(a.leader[i-1],p,box))))continue
          line(leader[0],leader[1]);line(leader[1],leader[2])
          marks.push({type:'circle',at:candidate.point,radius:.55,ink:{colour:PLAN_COLOURS.ink},fill:PLAN_COLOURS.ink})
          for(const [i,value]of lines.entries())marks.push({type:'text',at:{x,y:y+2.5+i*3.8},text:value,size:2.65,colour:PLAN_COLOURS.ink,align:'left'})
          obstacles.push(box);annotations.push({kind,box,anchor:candidate.point,leader,text:value});placed=true;break
        }
        if(placed)break
      }
      if(placed)break
    }
  }
  return {...drawing,marks,annotations}
}

function drawScene(page:PDFPage,font:PDFFont,d:InstallerDrawing,offsetX:number,offsetY:number){
  const H=page.getHeight()
  for(const m of d.marks){
    if(m.type==='line'){
      const width=m.ink.colour===PLAN_COLOURS.dimension||m.ink.colour===PLAN_COLOURS.muted?Math.max(.1,(m.ink.width??.2)*.85):m.ink.colour===PLAN_COLOURS.ink&&m.ink.width===.28?.38:m.ink.width??.2
      page.drawLine({start:{x:(offsetX+m.a.x)*MM,y:H-(offsetY+m.a.y)*MM},end:{x:(offsetX+m.b.x)*MM,y:H-(offsetY+m.b.y)*MM},thickness:width*MM,color:ink(m.ink.colour),...(m.ink.dash?{dashArray:[MM,MM]}:{})});continue
    }
    if(m.type==='circle'){page.drawCircle({x:(offsetX+m.at.x)*MM,y:H-(offsetY+m.at.y)*MM,size:m.radius*MM,borderWidth:(m.ink.width??.2)*MM,borderColor:ink(m.ink.colour),...(m.fill?{color:ink(m.fill)}:{})});continue}
    const value=safe(m.text),size=m.size*MM,w=font.widthOfTextAtSize(value,size),theta=-(m.angle??0)*Math.PI/180
    const cx=(offsetX+m.at.x)*MM,cy=H-(offsetY+m.at.y)*MM,half=m.align==='center'?w/2:0
    if(m.background){const bx=-half-.5*MM,by=-size*.7;page.drawRectangle({x:cx+Math.cos(theta)*bx-Math.sin(theta)*by,y:cy+Math.sin(theta)*bx+Math.cos(theta)*by,width:w+MM,height:size*1.4,rotate:degrees(-(m.angle??0)),color:rgb(1,1,1)})}
    page.drawText(value,{x:cx-Math.cos(theta)*half+Math.sin(theta)*size*.35,y:cy-Math.sin(theta)*half-Math.cos(theta)*size*.35,font,size,color:ink(m.colour),rotate:degrees(-(m.angle??0))})
  }
}

/** Returns a finisher so the title block gets the final count after report pages. */
export function drawInstallerSheet(page:PDFPage,font:PDFFont,bold:PDFFont,model:InstallerPlan,s:Settings,options:{brand:(page:PDFPage)=>void;date:string}){
  const W=page.getWidth()/MM,H=page.getHeight()/MM,span=W-20,cols=[10,10+span*.31,10+span*.73,W-10]
  const text=(value:string,x:number,y:number,size=2.6,heavy=false,colour=PLAN_COLOURS.ink)=>page.drawText(safe(value),{x:x*MM,y:page.getHeight()-y*MM,size:size*MM,font:heavy?bold:font,color:ink(colour)})
  const line=(x:number,y:number,x2:number,y2:number,width=.18,colour=PLAN_COLOURS.muted)=>page.drawLine({start:{x:x*MM,y:page.getHeight()-y*MM},end:{x:x2*MM,y:page.getHeight()-y2*MM},thickness:width*MM,color:ink(colour)})
  const heading=(value:string,x:number,y:number)=>text(value,x,y,1.95,true,PLAN_COLOURS.muted)
  const project=wrap(bold,s.quotation?.projectReference?.trim()||'Deck installation',2.8,cols[1]-cols[0]-8)
  const customer=wrap(font,s.quotation?.customerName?.trim()||'Customer not specified',2.6,cols[1]-cols[0]-8)
  const specs=[
    {value:`Board-driven frame / ${model.frame}`,heavy:true},
    {value:model.pedestal,heavy:false},
    {value:`Required height ${dimensionText(model.height.min)}-${dimensionText(model.height.max)} mm / ${model.pedestals.length} bases`,heavy:false},
    {value:`Area ${model.area.toFixed(2)} m² / Load ${model.load} kN/m² / Joist centres max ${model.joistCentres} mm`,heavy:false},
    {value:`Finished deck ${model.finishedHeight} mm / Ground variation ±${model.variation} mm`,heavy:false},
  ].flatMap(item=>wrap(item.heavy?bold:font,item.value,2.5,cols[2]-cols[1]-8).map(value=>({...item,value})))
  const dataHeight=Math.max(32,12+project.length*3.8+customer.length*3.6,9+specs.length*3.7),titleTop=H-10-14-dataHeight-18,dataTop=titleTop+18,noticeTop=dataTop+dataHeight
  page.drawRectangle({x:10*MM,y:10*MM,width:span*MM,height:(H-20)*MM,borderWidth:.3*MM,borderColor:ink(PLAN_COLOURS.muted)})
  options.brand(page)
  heading('INSTALLATION DRAWING',62,17)
  text('Framing & pedestal setting-out plan',62,25,W>300?4.1:3.6,true)
  line(10,32,W-10,32)
  heading('BOARD RUN',W-69,17)
  text(model.boardDirection==='horizontal'?'X / width':'Y / depth',W-69,25,2.5)
  const a={x:W-24,y:model.boardDirection==='horizontal'?23:18},b={x:model.boardDirection==='horizontal'?W-14:W-24,y:model.boardDirection==='horizontal'?23:27}
  line(a.x,a.y,b.x,b.y,.25,PLAN_COLOURS.ink)
  const dx=(b.x-a.x)/Math.hypot(b.x-a.x,b.y-a.y),dy=(b.y-a.y)/Math.hypot(b.x-a.x,b.y-a.y)
  line(b.x,b.y,b.x-dx*1.7-dy,b.y-dy*1.7+dx,.25,PLAN_COLOURS.ink);line(b.x,b.y,b.x-dx*1.7+dy,b.y-dy*1.7-dx,.25,PLAN_COLOURS.ink)

  const drawing=installerSheetDrawing(model,W-28,titleTop-40,font)
  drawScene(page,font,drawing,14,36)
  line(10,titleTop,W-10,titleTop,.3);line(10,dataTop,W-10,dataTop);line(10,noticeTop,W-10,noticeTop)
  const scaleColumn=W>300?110:86,keyLeft=10+scaleColumn
  line(keyLeft,titleTop,keyLeft,dataTop)
  heading('DRAWING SCALE',14,titleTop+4.5)
  text(`1:${drawing.scale} at A3 / print at 100%`,14,titleTop+9,2.6,true)
  // Keep the graphical scale inside its cell even for very small decks.
  const bar=Math.min(1000,model.width,Math.floor((scaleColumn-32)*drawing.scale)),barWidth=bar/drawing.scale,barY=titleTop+13
  line(14,barY,14+barWidth,barY,.5,PLAN_COLOURS.ink)
  for(const x of [14,14+barWidth])line(x,barY-1.2,x,barY+1.2,.2)
  text(`${dimensionText(bar)} mm`,17+barWidth,barY+.8,2.3)
  heading('DRAWING KEY',keyLeft+4,titleTop+4.5)
  const keys=[
    {label:'Joists / rim / blocking',kind:'joist'},
    ...(model.members.some(m=>m.kind==='bearer')?[{label:'Bearers',kind:'bearer'}]:[]),
    {label:'Pedestal base',kind:'pedestal'},
    {label:'Stock splice',kind:'splice'},
    {label:'Breaker centre line',kind:'breaker'},
  ]
  const keyWidth=(W-14-keyLeft-4)/3
  for(const [i,key]of keys.entries()){
    const x=keyLeft+4+(i%3)*keyWidth,y=titleTop+9+Math.floor(i/3)*5
    if(key.kind==='pedestal'){
      page.drawCircle({x:(x+4)*MM,y:page.getHeight()-(y-.8)*MM,size:1.45*MM,borderWidth:.23*MM,borderColor:ink(PLAN_COLOURS.joist),color:ink('#f2f5e7')})
      page.drawCircle({x:(x+4)*MM,y:page.getHeight()-(y-.8)*MM,size:.35*MM,color:ink(PLAN_COLOURS.joist)})
    }else if(key.kind==='splice'){
      line(x+2,y-2.3,x+5,y+.7,.22,PLAN_COLOURS.ink);line(x+2,y+.7,x+5,y-2.3,.22,PLAN_COLOURS.ink)
    }else if(key.kind==='breaker'){
      page.drawLine({start:{x:x*MM,y:page.getHeight()-(y-.8)*MM},end:{x:(x+8)*MM,y:page.getHeight()-(y-.8)*MM},thickness:.2*MM,color:ink('#75828a'),dashArray:[MM,MM]})
    }else line(x,y-.8,x+8,y-.8,key.kind==='bearer'?.55:.3,key.kind==='bearer'?PLAN_COLOURS.bearer:PLAN_COLOURS.joist)
    text(key.label,x+11,y,2.3)
  }

  for(const x of cols.slice(1,-1))line(x,dataTop,x,noticeTop)
  heading('PROJECT / CUSTOMER',14,dataTop+5)
  let y=dataTop+10
  for(const value of project){text(value,14,y,2.8,true);y+=3.8}
  y+=2
  for(const value of customer){text(value,14,y,2.6);y+=3.6}
  heading('FRAME & SUPPORTS',cols[1]+4,dataTop+5)
  for(const [i,item]of specs.entries())text(item.value,cols[1]+4,dataTop+10+i*3.7,2.5,item.heavy)
  const infoX=cols[2]+4
  heading('DRAWING INFORMATION',infoX,dataTop+5)
  text(model.reference,infoX,dataTop+10,2.8,true)
  text(`Issued ${options.date}`,infoX,dataTop+15,2.5)
  text('All dimensions in mm',infoX,dataTop+20,2.5)
  const status=model.heightFits?'FOR SITE VERIFICATION':'PEDESTAL HEIGHT RANGE NEEDS REVIEW'
  text(status,14,noticeTop+4.5,2.5,true,model.heightFits?'#626c2c':'#9c4e31')
  text('Verify dimensions on site. Supplier design of connections, perimeter framing and product compatibility is still required.',14,noticeTop+8.5,2.2)
  text('Do not scale resized prints. Support dimensions c/c in mm; repeated intervals shown once.',14,noticeTop+12,2.2,false,PLAN_COLOURS.muted)
  return (totalPages:number)=>text(`Sheet 1 / ${totalPages}`,infoX,dataTop+25,2.5)
}
