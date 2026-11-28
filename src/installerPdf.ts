import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import type { PDFPage, PDFFont } from 'pdf-lib'
import { dimensionText, installerPlan, PLAN_COLOURS } from './installerPlan.ts'
import type { Plan, Settings } from './planner.ts'
import { pdfBrand } from './pdfBrand.ts'
import { appendInstallationGuide } from './installationGuidePdf.ts'
import { installerReferenceSelection, loadInstallerReferenceAssets } from './installerReferences.ts'
import type { InstallerReferenceAssets } from './installerReferences.ts'
import { appendSupportPdfPage } from './supportPdf.ts'
import { drawInstallerSheet } from './installerSheetPdf.ts'

const MM=72/25.4
const colour=(hex:string)=>rgb(parseInt(hex.slice(1,3),16)/255,parseInt(hex.slice(3,5),16)/255,parseInt(hex.slice(5,7),16)/255)
// Built-in PDF fonts use WinAnsi; keep user text printable instead of failing on
// unsupported characters. Drawing coordinates and numerical precision are untouched.
const printable=(s:string)=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[–—]/g,'-').replace(/[·•]/g,' / ').replace(/[‘’]/g,"'").replace(/[“”]/g,'"').replace(/\s/g,' ').replace(/[^\x20-\x7e°²±×®€]/g,'?')

function text(page:PDFPage,font:PDFFont,value:string,x:number,y:number,size=3,ink=PLAN_COLOURS.ink){
  page.drawText(printable(value),{x:x*MM,y:page.getHeight()-y*MM,size:size*MM,font,color:colour(ink)})
}
function rule(page:PDFPage,x1:number,y1:number,x2:number,y2:number,ink=PLAN_COLOURS.muted,width=.2){
  page.drawLine({start:{x:x1*MM,y:page.getHeight()-y1*MM},end:{x:x2*MM,y:page.getHeight()-y2*MM},thickness:width*MM,color:colour(ink)})
}
function wrap(font:PDFFont,value:string,size:number,width:number){
  const words=printable(value).split(' '),lines:string[]=[];let line=''
  for(const word of words){const candidate=line?line+' '+word:word;if(line&&font.widthOfTextAtSize(candidate,size*MM)>width*MM){lines.push(line);line=word}else line=candidate}
  if(line)lines.push(line);return lines
}
export async function exportInstallerPdf(plan:Plan,s:Settings,options:{now?:Date;logo?:Uint8Array;references?:InstallerReferenceAssets;includeReferences?:boolean}={}){
  if(!plan.frame.geometryPass)throw new Error('Resolve the support geometry before downloading an installer plan.')
  const model=installerPlan(plan,s),doc=await PDFDocument.create(),font=await doc.embedFont(StandardFonts.Helvetica),bold=await doc.embedFont(StandardFonts.HelveticaBold)
  const now=options.now??new Date(),date=new Intl.DateTimeFormat('en-IE',{dateStyle:'medium',timeZone:'Europe/Dublin'}).format(now)
  const brand=await pdfBrand(doc,options.logo)
  doc.setTitle(`BetterDeck installer plan ${model.reference}`);doc.setAuthor('BetterDeck');doc.setCreator('BetterPlan');doc.setCreationDate(now);doc.setModificationDate(now)
  const portrait=model.depth>model.width*1.2,W=portrait?297:420,H=portrait?420:297
  const header=(page:PDFPage,title:string)=>{
    const w=page.getWidth()/MM
    brand(page)
    text(page,bold,title,63,27,w>300?4.2:3.5)
    const ref=model.reference+'  |  '+date
    text(page,font,ref,w-14-font.widthOfTextAtSize(ref,2.7*MM)/MM,16,2.7)
    rule(page,14,36,w-14,36,'#d8dfcb')
  }
  const cover=doc.addPage([W*MM,H*MM])
  const sheetBrand=await pdfBrand(doc,options.logo,{left:15,top:11,height:19})
  const finishSheet=drawInstallerSheet(cover,font,bold,model,s,{brand:sheetBrand,date})

  await appendSupportPdfPage(doc,plan,s,{now,logo:options.logo,diagramColours:true})
  appendInstallationGuide(doc,font,bold,plan,s,header)

  const notes=doc.addPage([420*MM,297*MM]);header(notes,'Specification & installation notes')
  let noteY=45
  const paragraphs=[
    `Frame: ${model.frame}. Aluminium stock: ${model.frameStock} m. Entered bearing face: ${model.faceWidth} mm; minimum board-end bearing: ${model.bearing} mm.`,
    `Construction: Board-driven joists, blocking and collectors. Applied minimum frame-end recess for fascia: ${dimensionText(model.construction.fasciaClearance)} mm from the outside deck outline. Picture-frame boards are included on ${model.edges.filter(e=>e.framingBoard).length} outside edges; omitted on ${model.edges.filter(e=>!e.framingBoard).length} outside edges.`,
    `Support arrangement: ${model.construction.supportArrangement==='same-depth-headers'?'Same-depth support headers and connected joist sections. No added bearer tier.':'Pedestal grid with local opening trims.'}` ,
    `Entered end-overhang limits: 35 mm profile - ${model.construction.joistOverhang35===null?'pending supplier value':dimensionText(model.construction.joistOverhang35)+' mm'}; 80 mm profile - ${model.construction.joistOverhang80===null?'pending supplier value':dimensionText(model.construction.joistOverhang80)+' mm'}. Confirm the applicable connection, load and end-overhang limits with the supplier.`,
    ...model.construction.verification.notes,
    ...model.construction.checks.map(c=>`${c.ok?'PASS':'REVIEW'} - ${c.name}: ${c.detail}`),
    `Decking: ${model.boardWidth} × ${model.boardThickness} mm; ${model.boardStock} m stock; boards run across the ${model.boardDirection==='horizontal'?'physical X (width)':'physical Y (depth)'} axis.`,
    `Pedestal: ${model.pedestal}. Required adjustment range: ${dimensionText(model.height.min)}-${dimensionText(model.height.max)} mm. Average height and ground variation do not provide a surveyed height for each pedestal.`,
    `Actual maximum primary span ${dimensionText(model.primarySpan)} mm / limit ${model.primaryLimit} mm. ${model.secondaryLimit?`Actual maximum secondary span ${dimensionText(model.secondarySpan)} mm / limit ${model.secondaryLimit} mm.`:''}`,
    `Structural source: BetterDeck Aluminium Profiles Design, 1513-1 revision 2 (15 June 2021), case ${plan.frame.rule.sheet}; source PDF pages ${installerReferenceSelection(s).pages.join(', ')}.`,
    'Drawing dimensions refer to the current model in millimetres. Verify the marked lengths and actual support locations on site. Do not measure from a resized screen or print.',
    ...model.warnings,
  ]
  let page=notes
  for(const paragraph of new Set(paragraphs)){
    const lines=wrap(font,paragraph,3,390)
    if(noteY+lines.length*4.5+5>276){page=doc.addPage([420*MM,297*MM]);header(page,'Installation notes - continued');noteY=45}
    for(const line of lines){text(page,font,line,14,noteY,3);noteY+=4.5}noteY+=5
  }
  const references=options.includeReferences===false?undefined:options.references??(typeof window!=='undefined'?await loadInstallerReferenceAssets(s):undefined)
  const generatedPages=doc.getPages()
  if(references){
    const selection=installerReferenceSelection(s)
    const referencePage=doc.addPage([420*MM,297*MM]);header(referencePage,'Frame illustration & relevant span report')
    text(referencePage,bold,`${model.frame} | ${s.load} kN/m² live load | Composite decking / K Series`,14,46,3.8)
    text(referencePage,font,`Report 1513-1 revision 2, case ${plan.frame.rule.sheet}. Included source PDF pages: ${selection.pages.join(', ')}.`,14,54,3)
    if(selection.illustration){
      if(!references.illustration)throw new Error('The matching frame illustration is missing.')
      const image=await doc.embedPng(references.illustration),scale=Math.min(392*MM/image.width,194*MM/image.height),width=image.width*scale,height=image.height*scale
      referencePage.drawImage(image,{x:(referencePage.getWidth()-width)/2,y:referencePage.getHeight()-64*MM-height,width,height})
      text(referencePage,font,'Supplier illustration of the selected two-tier arrangement. Use the selected-load report pages for spans.',14,267,2.8)
    }else{
      text(referencePage,bold,'Single-layer Alu-Joist on pedestals',14,76,5)
      text(referencePage,font,'The supplied two-tier illustrations do not match this arrangement; the guide shows your actual build-up.',14,88,3)
      text(referencePage,font,`Maximum primary span in this plan: ${dimensionText(model.primarySpan)} mm. Selected report limit: ${model.primaryLimit} mm.`,14,102,3.4)
      text(referencePage,font,`Joist spacing: ${s.joistSpacing} mm. Selected profile: ${plan.frame.rule.joist} mm.`,14,113,3.4)
    }
    text(referencePage,font,'The following pages are unchanged extracts from the supplied report. PDF page numbers are one higher than printed Sheet No.',14,276,2.7)
    generatedPages.push(referencePage)
    const source=await PDFDocument.load(references.spanReport)
    if(source.getPageCount()!==67)throw new Error('The bundled span report does not match the reviewed 67-page revision.')
    for(const page of await doc.copyPages(source,selection.pages.map(n=>n-1)))doc.addPage(page)
  }
  const count=doc.getPageCount()
  finishSheet(count)
  for(const [i,page]of generatedPages.entries()){if(i===0)continue;const w=page.getWidth()/MM,h=page.getHeight()/MM;text(page,font,`${model.reference} | BetterDeck® | Site verification required`,14,h-5,2.2,PLAN_COLOURS.muted);text(page,font,`${i+1} / ${count}`,w-29,h-5,2.2,PLAN_COLOURS.muted)}
  return doc.save()
}
