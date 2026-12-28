import Link from 'next/link'
import { redirect } from 'next/navigation'
import { AttentionError, getAttentionAccess } from '@/lib/atencion-core'
import { favorableRate, loadSaraLearningReport, saraLearningTopics, type SaraLearningPendingReason, type SaraLearningSnapshot, type SaraLearningTopic } from '@/lib/integraciones/movil-ai/collections-live/sara-learning-report'
import FinserNavigation from '@/app/dashboard/_components/finser-navigation'
import styles from './learning.module.css'

export const dynamic='force-dynamic'
export const metadata={title:'Aprendizaje de Sara | FINSER PAY',description:'Resultados agregados de las respuestas de Sara.'}

const topicNames:Record<SaraLearningTopic,string>={
  greeting:'Saludos',clarification:'Aclaraciones','document-request':'Solicitud de cédula','payment-methods':'Medios de pago','extension-info':'Información de prórrogas',
}
const stateText={
  disabled:'Aprendizaje desactivado',pending:'Revisión pendiente',
  'no-sample':'Sin resultados medibles',active:'Revisión de hoy disponible',
}
const stateDetail={
  disabled:'El experimento de lenguaje todavía no está habilitado para este servicio.',
  pending:'Aún no se ha podido comprobar la revisión completa de hoy.',
  'no-sample':'Se registró una revisión, pero todavía no hay respuestas con resultado favorable o desfavorable conocido.',
  active:'Las proporciones muestran la decisión vigente de hoy por tipo de respuesta.',
}
const pendingDetails:Record<SaraLearningPendingReason,string>={
  schema_missing:'La estructura de almacenamiento del aprendizaje todavía no está disponible.',
  owner_inactive:'No se pudo comprobar una autorización vigente del servicio de Sara.',
  no_snapshot:'El servicio vigente aún no ha registrado una revisión para hoy.',
  incomplete_snapshot:'La revisión de hoy no contiene todas las categorías esperadas.',
  invalid_aggregate:'Los resultados disponibles no superaron la comprobación de integridad.',
  read_unavailable:'No fue posible consultar los resultados del aprendizaje en este momento.',
}
const pct=new Intl.NumberFormat('es-CO',{style:'percent',maximumFractionDigits:1})
const count=new Intl.NumberFormat('es-CO')
const dayFormatter=new Intl.DateTimeFormat('es-CO',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'})
const dayText=(day:string)=>dayFormatter.format(new Date(day+'T00:00:00Z'))

function Rate({sample}:{sample:SaraLearningSnapshot['baseline']}){
  const rate=favorableRate(sample)
  return <div className={styles.rate}>
    <strong className={styles.rateNumber}>{rate===null?'Sin muestra':pct.format(rate)}</strong>
    {rate!==null&&<progress value={rate} max={1} aria-label={`Tasa favorable: ${pct.format(rate)}`} />}
    <small>{count.format(sample.positive)} favorables · {count.format(sample.negative)} desfavorables · {count.format(sample.neutral)} sin señal concluyente</small>
  </div>
}

export default async function SaraLearningPage(){
  const actor=await getAttentionAccess().catch((error:unknown)=>{
    if(error instanceof AttentionError&&error.status===401)redirect('/aliados')
    if(error instanceof AttentionError&&error.status===403)redirect('/dashboard')
    throw error
  })
  if(!actor.central||!actor.admin)redirect('/dashboard/atencion')
  const report=await loadSaraLearningReport(actor)
  const byTopic=new Map(report.current.map(row=>[row.topic,row]))
  return <>
    <FinserNavigation plainBrand originalWordmark admin adminCentral nombreUsuario={actor.name} rolUsuario="ADMIN" variant="administration" activeSection="operation" />
    <main className={styles.page}>
      <Link href="/dashboard/atencion" className={styles.back}>← Volver a Atención</Link>
      <header className={styles.heading}>
        <div><h1>Aprendizaje diario de Sara</h1><p>Seguimiento de las respuestas de atención en FINSER PAY.</p></div>
        <div className={styles.revision}><span>Regla de lenguaje</span><strong>{report.algorithm}</strong><span>{dayText(report.today)}</span></div>
      </header>
      <section className={styles.status} aria-label="Estado de aprendizaje">
        <h2>{stateText[report.state]}</h2><p>{report.pendingReason?pendingDetails[report.pendingReason]:stateDetail[report.state]}</p>
        {report.currentTopicCount!==null?<p>Categorías verificadas hoy: <strong>{report.currentTopicCount} de {saraLearningTopics.length}</strong>.</p>:report.state==='pending'?<p>Categorías verificadas hoy: aún sin comprobación.</p>:null}
        {report.state==='pending'&&<p>Cuando no existe una revisión vigente, Sara conserva la respuesta base.</p>}
      </section>
      <section aria-labelledby="currentTitle">
        <div className={styles.sectionTitle}><h2 id="currentTitle">Distribución de respuestas de hoy</h2><p>El porcentaje indica cuántas respuestas pueden usar la variante de lenguaje en cada categoría.</p></div>
        <div className={styles.topicGrid}>{saraLearningTopics.map(topic=>{
          const row=byTopic.get(topic),weight=row?.weight??(report.currentTopicCount!==null||report.state==='disabled'?0:null)
          return <article key={topic} className={styles.topic}>
            <h3>{topicNames[topic]}</h3><div className={styles.share}><strong>{weight===null?'—':`${weight}%`}</strong><span>Variante</span></div>
            {weight!==null&&<><progress value={weight} max={100} aria-label={`Distribución de variante para ${topicNames[topic]}: ${weight}%`} /><p>{100-weight}% respuesta base</p></>}
            {row?<small>Revisión del {dayText(row.day)}</small>:<small>{weight===null?'Sin comprobación':'Sin revisión de hoy'}</small>}
          </article>
        })}</div>
      </section>
      <section aria-labelledby="historyTitle" className={styles.history}>
        <div className={styles.sectionTitle}><h2 id="historyTitle">Evolución por revisión</h2><p>Fechas de revisión del {dayText(report.from)} al {dayText(report.today)}.</p></div>
        <p className={styles.method}>Cada revisión analiza los siete días completos anteriores. Los periodos se superponen. Se toma la primera respuesta entregada por tema de cada conversación y su contestación válida durante los siguientes 30 minutos.</p>
        <p className={styles.method}>Señales favorables: agradecimiento, comprensión o continuación de la consulta esperada. Señales desfavorables: repetición de la pregunta, manifestación de confusión o solicitud de un asesor. Se muestran aparte las respuestas sin señal concluyente. La tasa favorable se calcula sobre los resultados conocidos y mide el avance de la conversación, sin medir directamente la satisfacción.</p>
        {report.history.length?<div className={styles.tableScroll} tabIndex={0} role="region" aria-label="Historial de resultados de aprendizaje">
          <table className={styles.table}>
            <caption className={styles.sr}>Resultados agregados de cada día y tipo de respuesta</caption>
            <thead><tr><th scope="col">Revisión</th><th scope="col">Tipo de respuesta</th><th scope="col">Respuesta base</th><th scope="col">Variante</th><th scope="col">Distribución de variante</th></tr></thead>
            <tbody>{report.history.map(row=><tr key={`${row.day}:${row.topic}`}><td>{dayText(row.day)}</td><th scope="row">{topicNames[row.topic]}</th><td><Rate sample={row.baseline} /></td><td><Rate sample={row.alternative} /></td><td><strong>{row.weight}%</strong></td></tr>)}</tbody>
          </table>
        </div>:<p className={styles.empty}>Todavía no hay revisiones registradas en el periodo.</p>}
        <p className={styles.method}>La elección diaria prueba la variante con un 20% cuando faltan resultados o no hay una diferencia concluyente. Puede favorecerla con un 80% si mejora, o volver a la respuesta base si empeora. Compara al menos doce resultados conocidos por opción y quince puntos porcentuales de diferencia. Los controles financieros y de identidad permanecen vigentes.</p>
      </section>
    </main>
  </>
}
