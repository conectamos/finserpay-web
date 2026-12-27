import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { MULTI_FINANCE_INITIAL_ACT as act } from '../../lib/integraciones/movil-ai/holder-data-intake/initial-multi-finance-consent.ts';
import { MULTI_FINANCE_PRIVACY_NOTICE as notice } from '../../lib/integraciones/movil-ai/multi-finance-origination/privacy-notice.ts';

export function buildApprovedOriginationDocuments() {
  if (notice.approvedForRealClients !== true || notice.activationReadiness.contentApprovedByOwner !== true ||
      act.purpose !== notice.purpose) throw Error('Documentos de originación sin aprobación de contenido.');
  const material = [
    ['act',act,[act.version,act.purpose,act.text,act.recipients.map(r=>[r.id,r.name]),act.privacyLinks.map(l=>[l.label,l.href])]],
    ['notice',notice,[notice.version,notice.purpose,notice.title,notice.summary,notice.sections.map(s=>[s.heading,s.text]),
      notice.privacyLinks.map(l=>[l.label,l.href]),notice.contacts.map(c=>[c.label,c.value])]],
  ];
  return material.map(([kind,object,values])=>{
    const canonical_content=JSON.stringify(values);
    const digest=createHash('sha256').update(canonical_content,'utf8').digest('hex');
    if(digest!==object.digest)throw Error('La huella del documento de originación no coincide.');
    return {kind,version:object.version,digest,canonical_content};
  });
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const documents=buildApprovedOriginationDocuments();
  await writeFile(new URL('./origination-documents.json',import.meta.url),JSON.stringify(documents),'utf8');
  console.log(JSON.stringify(documents.map(({kind,version,digest})=>({kind,version,digest}))));
}
