import test from 'node:test'
import assert from 'node:assert/strict'
import { inflateSync } from 'node:zlib'
import { PDFArray, PDFDocument, PDFRawStream, StandardFonts } from 'pdf-lib'
import type { PDFPage } from 'pdf-lib'
import { DEFAULT_SETTINGS, planDeck } from '../src/planner.ts'
import { installerDrawing, installerPlan, PLAN_COLOURS } from '../src/installerPlan.ts'
import { installerSheetDrawing } from '../src/installerSheetPdf.ts'
import { exportInstallerPdf } from '../src/installerPdf.ts'

const MM=72/25.4
function content(pdf:PDFDocument,page:PDFPage){
  const values=page.node.Contents(),streams=values instanceof PDFArray?values.asArray():[values]
  return streams.map(value=>inflateSync(pdf.context.lookup(value,PDFRawStream).getContents()).toString('latin1')).join('')
}
function textRuns(stream:string){
  return [...stream.matchAll(/BT\n([\s\S]*?)ET/g)].flatMap(([,block])=>{
    const font=block.match(/\/(\S+) ([\d.]+) Tf/),matrix=block.match(/1 0 0 1 ([\d.-]+) ([\d.-]+) Tm/),value=block.match(/<([A-F\d]+)> Tj/)
    return font&&matrix&&value?[{font:font[1],size:Number(font[2]),x:Number(matrix[1]),y:Number(matrix[2]),text:Buffer.from(value[1],'hex').toString('latin1')}]:[]
  })
}

test('the PDF sheet includes saved details, the drawn key, physical axes and a correctly sized scale bar',async()=>{
  const s={...DEFAULT_SETTINGS,quotation:{projectReference:'Garden terrace',customerName:'Alex Murphy'}},plan=planDeck(s)
  const pdf=await PDFDocument.load(await exportInstallerPdf(plan,s,{now:new Date('2026-06-01T23:30:00Z'),includeReferences:false}))
  const page=pdf.getPage(0),stream=content(pdf,page),runs=textRuns(stream),labels=runs.map(r=>r.text)
  for(const value of ['Garden terrace','Alex Murphy',installerPlan(plan,s).reference,'Issued 2 Jun 2026','DRAWING KEY','PROJECT / CUSTOMER','FRAME & SUPPORTS','DRAWING INFORMATION','Joists / rim / blocking','Bearers','Pedestal base','Stock splice','Breaker centre line','X','Y','X / width','FOR SITE VERIFICATION',`Sheet 1 / ${pdf.getPageCount()}`])assert.ok(labels.includes(value),value)
  for(const hex of [PLAN_COLOURS.joist,PLAN_COLOURS.bearer]){
    const expected=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255)
    assert.ok([...stream.matchAll(/([\d.]+) ([\d.]+) ([\d.]+) RG/g)].some(m=>expected.every((v,i)=>Math.abs(v-Number(m[i+1]))<1e-8)),`Original ${hex} strokes retained`)
  }
  const key=stream.slice(stream.indexOf(Buffer.from('DRAWING KEY').toString('hex').toUpperCase()),stream.indexOf(Buffer.from('PROJECT / CUSTOMER').toString('hex').toUpperCase()))
  assert.match(key,/ c\n/,'The legend draws the pedestal circle')
  assert.match(key,/\[[\d.]+ [\d.]+\] 0 d/,'The legend draws a dashed breaker line')
  const scale=Number(labels.find(t=>/^1:\d+ at A3/.test(t))!.match(/^1:(\d+)/)![1]),bar=runs.find(r=>/^\d+(\.\d+)? mm$/.test(r.text))!
  const barWidth=bar.x/MM-17
  assert.ok(Math.abs(parseFloat(bar.text)/barWidth-scale)<1e-8,'The printed scale label and graphical bar agree')
  const paths=[...stream.matchAll(/([\d.-]+) ([\d.-]+) m\n([\d.-]+) ([\d.-]+) l/g)]
  assert.ok(paths.some(m=>Math.abs(Number(m[1])-14*MM)<1e-7&&Math.abs(Number(m[3])-(14+barWidth)*MM)<1e-7&&Math.abs(Number(m[2])-bar.y-.8*MM)<1e-7&&m[2]===m[4]),'The scale bar has the measured vector length')
  assert.ok(textRuns(content(pdf,pdf.getPage(1))).some(r=>r.text==='3D joist & pedestal support frame'))
})

test('PDF annotations preserve every shared drawing mark and point to actual framing or bases',async()=>{
  const doc=await PDFDocument.create(),font=await doc.embedFont(StandardFonts.Helvetica)
  for(const direction of ['horizontal','vertical'] as const){
    const s={...DEFAULT_SETTINGS,direction},model=installerPlan(planDeck(s),s),base=installerDrawing(model,392,185,3,false),sheet=installerSheetDrawing(model,392,185,font)
    assert.deepEqual(sheet.marks.slice(0,base.marks.length),base.marks)
    assert.equal(sheet.annotations.length,3)
    const left=(sheet.width-model.width/sheet.scale)/2,top=(sheet.height-model.depth/sheet.scale)/2
    for(const a of sheet.annotations){
      assert.ok(a.box.x>=0&&a.box.x+a.box.w<=sheet.width&&a.box.y>=0&&a.box.y+a.box.h<=sheet.height)
      assert.ok(a.box.x+a.box.w<left||a.box.x>left+model.width/sheet.scale,'Notes remain outside the framing')
      const p={x:(a.anchor.x-left)*sheet.scale,y:(a.anchor.y-top)*sheet.scale}
      if(a.kind==='pedestal')assert.ok(model.pedestals.some(q=>Math.hypot(q.x-p.x,q.y-p.y)<1e-6))
      else assert.ok(model.members.some(m=>{
        if(m.kind!==a.kind)return false
        const dx=m.b.x-m.a.x,dy=m.b.y-m.a.y,t=((p.x-m.a.x)*dx+(p.y-m.a.y)*dy)/(dx*dx+dy*dy)
        return t>=0&&t<=1&&Math.hypot(m.a.x+t*dx-p.x,m.a.y+t*dy-p.y)<1e-6
      }))
    }
    for(const [i,a]of sheet.annotations.entries())for(const b of sheet.annotations.slice(i+1))assert.ok(a.box.x+a.box.w<=b.box.x||b.box.x+b.box.w<=a.box.x||a.box.y+a.box.h<=b.box.y||b.box.y+b.box.h<=a.box.y)
  }
})

test('single-layer frames omit bearer notes and crowded margins omit callouts without losing dimensions',async()=>{
  const doc=await PDFDocument.create(),font=await doc.embedFont(StandardFonts.Helvetica),s={...DEFAULT_SETTINGS,frame:'big' as const},model=installerPlan(planDeck(s),s)
  const roomy=installerSheetDrawing(model,392,185,font)
  assert.deepEqual(roomy.annotations.map(a=>a.kind),['joist','pedestal'])
  const cramped=installerSheetDrawing(model,200,150,font),base=installerDrawing(model,200,150,3,false)
  assert.equal(cramped.annotations.length,0)
  assert.deepEqual(cramped.marks.slice(0,base.marks.length),base.marks)
  const pdf=await PDFDocument.load(await exportInstallerPdf(planDeck(s),s,{includeReferences:false})),labels=textRuns(content(pdf,pdf.getPage(0))).map(r=>r.text)
  assert.ok(!labels.includes('Bearers'))
  assert.ok(labels.some(l=>l.includes(model.frame)))
  assert.ok(labels.includes(model.pedestal))
})

test('portrait title blocks wrap maximum unbroken names within their cells without losing characters',async()=>{
  const s={...DEFAULT_SETTINGS,direction:'vertical' as const,polygon:[{x:0,y:0},{x:2,y:0},{x:2,y:6},{x:0,y:6}],quotation:{projectReference:'W'.repeat(100),customerName:'W'.repeat(160)}}
  const pdf=await PDFDocument.load(await exportInstallerPdf(planDeck(s),s,{includeReferences:false})),page=pdf.getPage(0),runs=textRuns(content(pdf,page))
  assert.ok(page.getWidth()<page.getHeight());assert.ok(runs.some(r=>r.text==='Y / depth'))
  const regular=await pdf.embedFont(StandardFonts.Helvetica),bold=await pdf.embedFont(StandardFonts.HelveticaBold),names=runs.filter(r=>/^W+$/.test(r.text)),right=(10+(297-20)*.31-4)*MM
  assert.equal(names.filter(r=>r.font.startsWith('Helvetica-Bold')).map(r=>r.text).join(''),s.quotation.projectReference)
  assert.equal(names.filter(r=>!r.font.startsWith('Helvetica-Bold')).map(r=>r.text).join(''),s.quotation.customerName)
  const top=runs.find(r=>r.text==='PROJECT / CUSTOMER')!.y,bottom=runs.find(r=>r.text==='FOR SITE VERIFICATION')!.y
  for(const run of names){
    const font=run.font.startsWith('Helvetica-Bold')?bold:regular
    assert.ok(run.x>=14*MM&&run.x+font.widthOfTextAtSize(run.text,run.size)<=right+.01)
    assert.ok(run.y<top&&run.y-run.size>bottom+3*MM)
  }
})
