import{mkdtempSync,rmSync}from'node:fs'
import{tmpdir}from'node:os'
import{join}from'node:path'
import{afterEach,beforeEach,describe,expect,it}from'vitest'
import*as XLSX from'xlsx'
import{Database}from'../server/db/database.js'
import{AuthCodeRepository}from'../server/repositories/auth-code-repository.js'
import{AuditService}from'../server/services/audit-service.js'
import{ExcelService}from'../server/services/excel-service.js'

function workbook(rows:Record<string,string>[]){const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.json_to_sheet(rows),'codes');return XLSX.write(book,{type:'buffer',bookType:'xlsx'})as Buffer}

/** 复现第三方工具（如 openpyxl）写出偏小 dimension 的文件：单元格完整存在，但 <dimension> 只覆盖前两行。 */
function truncatedWorkbook(rows:Record<string,string>[]){
  const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.json_to_sheet(rows),'codes')
  const raw=XLSX.write(book,{type:'buffer',bookType:'xlsx',compression:false})as Buffer
  // 等长替换 dimension 中的行号，避免破坏 zip 的存储布局。
  const patched=raw.toString('latin1').replace(/(<dimension ref="A1:[A-Z]+)(\d+)(")/,(_match,head:string,digits:string,tail:string)=>`${head}${'0'.repeat(digits.length-1)}2${tail}`)
  return Buffer.from(patched,'latin1')
}

describe('Excel inventory import',()=>{
  let dir:string,database:Database,repo:AuthCodeRepository,service:ExcelService
  beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),'auth-excel-test-'));database=new Database(join(dir,'db.sqlite'));repo=new AuthCodeRepository(database);service=new ExcelService(repo,new AuditService(database))})
  afterEach(()=>{database.close();rmSync(dir,{recursive:true,force:true})})

  it('previews duplicate status and imports only unique rows with generated batch and custom payload',()=>{
    repo.create({pid:'P1',did:'D1',license:'OLD-1',payload:{}})
    repo.create({pid:'P2',did:'D2',license:'OLD-2',payload:{}});repo.claimNext('P2','AA:BB:CC:11:22:33')
    const file=workbook([{pid:'P1',did:'D1',license:'NEW-1',model:'A'},{pid:'P2',did:'D2',license:'NEW-2',model:'B'},{pid:'P3',did:'D3',license:'NEW-3',model:'C'},{pid:'P3',did:'D3',license:'NEW-3',model:'C'}])
    const preview=service.preview(file)
    expect(preview).toMatchObject({totalRows:4,validCount:1,duplicateCount:3})
    expect(preview.sourceBatch).toMatch(/^\d{8}_\d{4}$/)
    expect(preview.duplicates.map(item=>item.duplicateLabel)).toEqual(['未分配','已分配','导入文件内'])
    const result=service.import(file,preview.sourceBatch)
    expect(result).toMatchObject({inserted:1,skipped:3,sourceBatch:preview.sourceBatch})
    expect(repo.findByPidDid('P3','D3')).toMatchObject({sourceBatch:preview.sourceBatch,payload:{did:'D3',license:'NEW-3',model:'C'}})
  })

  it('creates a template containing only pid, did and license columns',()=>{
    const book=XLSX.read(service.template(),{type:'buffer'});const rows=XLSX.utils.sheet_to_json<Record<string,string>>(book.Sheets[book.SheetNames[0]])
    expect(Object.keys(rows[0])).toEqual(['pid','did','license'])
  })

  it('reads every row when the file declares a smaller dimension than its real data range',()=>{
    const file=truncatedWorkbook([{pid:'P1',did:'D1',license:'L1'},{pid:'P2',did:'D2',license:'L2'},{pid:'P3',did:'D3',license:'L3'}])
    expect(service.preview(file)).toMatchObject({totalRows:3,validCount:3,duplicateCount:0})
    expect(service.import(file,'BATCH-T').inserted).toBe(3)
  })

  it('uses the page PID only when the workbook has no pid column',()=>{
    const file=workbook([{did:'D10',license:'L10',model:'gateway'}])
    expect(()=>service.preview(file)).toThrow('导入文件缺少必填列：pid')
    const preview=service.preview(file,'BATCH-1','PAGE-PID')
    expect(preview).toMatchObject({validCount:1,sourceBatch:'BATCH-1'})
    service.import(file,'BATCH-1','PAGE-PID')
    expect(repo.findByPidDid('PAGE-PID','D10')).toMatchObject({license:'L10',payload:{did:'D10',license:'L10',model:'gateway'}})
    service.import(workbook([{pid:'FILE-PID',did:'D11',license:'L11'}]),'BATCH-2','PAGE-PID')
    expect(repo.findByPidDid('FILE-PID','D11')).not.toBeNull()
    expect(repo.findByPidDid('PAGE-PID','D11')).toBeNull()
  })

  it('appends _test/_dev to imported PIDs by environment, defaults to production and keeps production PIDs unchanged',()=>{
    const file=workbook([{pid:'abcdefg',did:'D-ENV-1',license:'L-ENV-1'}])
    const prodPreview=service.preview(file,'ENV-PROD')
    expect(prodPreview).toMatchObject({environment:'prod',validCount:1})
    service.import(file,'ENV-PROD')
    expect(repo.findByPidDid('abcdefg','D-ENV-1')).not.toBeNull()
    expect(repo.findByPidDid('abcdefg_test','D-ENV-1')).toBeNull()

    const testPreview=service.preview(file,'ENV-TEST','','test')
    expect(testPreview).toMatchObject({environment:'test',validCount:1})
    service.import(file,'ENV-TEST','',{environment:'test'})
    expect(repo.findByPidDid('abcdefg_test','D-ENV-1')).not.toBeNull()
    service.import(file,'ENV-DEV','',{environment:'开发环境'})
    expect(repo.findByPidDid('abcdefg_dev','D-ENV-1')).not.toBeNull()
    expect(database.raw.prepare("SELECT pid FROM import_batch_rows WHERE did='D-ENV-1' ORDER BY id").all().map(row=>(row as {pid:string}).pid)).toEqual(['abcdefg','abcdefg_test','abcdefg_dev'])

    // The page default PID is suffixed too when the workbook has no pid column.
    const noPid=workbook([{did:'D-ENV-DEFAULT',license:'L-ENV-DEFAULT'}])
    service.import(noPid,'ENV-DEFAULT','abcdefg',{environment:'test'})
    expect(repo.findByPidDid('abcdefg_test','D-ENV-DEFAULT')).not.toBeNull()

    // Final PID length is validated after appending the suffix.
    let lengthError:unknown
    try{service.preview(workbook([{pid:'x'.repeat(98),did:'D-ENV-LONG',license:'L-ENV-LONG'}]),'ENV-LONG','','test')}
    catch(error){lengthError=error}
    expect((lengthError as Error)?.message).toBe('导入校验失败')
    expect((lengthError as {details?:string[]})?.details).toEqual(['第 2 行：PID 长度不能超过 100'])
  })

  it('checks duplicates against the suffixed PID and rejects unknown environments without writing batches',()=>{
    repo.create({pid:'P1_test',did:'D1',license:'OLD',payload:{}})
    const file=workbook([{pid:'P1',did:'D1',license:'NEW'}])
    expect(service.preview(file,'ENV-DUP-PROD')).toMatchObject({environment:'prod',validCount:1,duplicateCount:0})
    const testPreview=service.preview(file,'ENV-DUP-TEST','','test')
    expect(testPreview).toMatchObject({environment:'test',validCount:0,duplicateCount:1})
    expect(testPreview.duplicates[0]).toMatchObject({row:2,pid:'P1_test',did:'D1',duplicateWith:'available'})
    expect(service.import(file,'ENV-DUP-TEST','',{environment:'test'})).toMatchObject({inserted:0,skipped:1})
    expect(service.preview(file,'ENV-DUP-DEV','','dev')).toMatchObject({validCount:1,duplicateCount:0})

    const batchesBefore=Number((database.raw.prepare('SELECT COUNT(*) total FROM import_batches').get() as {total:number}).total)
    expect(()=>service.preview(file,'ENV-BAD','','staging')).toThrow('导入环境无效')
    expect(()=>service.import(file,'ENV-BAD','',{environment:'staging'})).toThrow('导入环境无效')
    expect(Number((database.raw.prepare('SELECT COUNT(*) total FROM import_batches').get() as {total:number}).total)).toBe(batchesBefore)
  })
})
