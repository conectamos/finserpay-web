import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

// This script is installed in scripts/movil-ai-mfin. The helper imports only
// node:crypto at runtime; its TypeScript imports are types and are stripped.
const sourceUrl=new URL('../../lib/integraciones/movil-ai/delivery-status-c02-pin.ts',import.meta.url);
const outputUrl=new URL('./delivery-status-c02-pin.cjs',import.meta.url);
const source=readFileSync(sourceUrl,'utf8').replace(/\r\n/g,'\n');
const result=ts.transpileModule(source,{fileName:fileURLToPath(sourceUrl),reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
if(result.diagnostics?.some(item=>item.category===ts.DiagnosticCategory.Error)||
  [...result.outputText.matchAll(/require\("([^"]+)"\)/g)].some(match=>match[1]!=='node:crypto')||
  !result.outputText.includes('exports.prepareC02DeliveryPin'))throw Error('No se acreditó el comprobador protegido de entrega.');
writeFileSync(outputUrl,result.outputText);
console.log(JSON.stringify({artifact:'delivery-status-c02-pin.cjs',sha256:createHash('sha256').update(result.outputText).digest('hex')}));
