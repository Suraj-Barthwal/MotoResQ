'use client'
import { useState } from 'react'
import { useList } from '@/components/lists'
import { PhotoButton } from '@/components/photo'
import { Button, buttonClass, Loading, Panel, Problem, Select } from '@/components/ui'
import { api, type ApiError, type Doc } from '@/lib/api'
import { t } from '@/lib/i18n'

export function Documents() {
  const { rows, error, reload } = useList<Doc>('/v1/provider/documents', 'documents')
  const [kind, setKind] = useState('licence')
  const [problem, setProblem] = useState('')
  return (
    <Panel title={t.docs.title}>
      <p className="mb-4 text-soft">{t.docs.why}</p>
      {error ? <Problem message={error.message} onRetry={reload} /> : !rows ? <Loading /> : !rows.length ? <p className="mb-4 text-lg">{t.docs.none}</p> : (
        <ul className="mb-4">{rows.map((d) => (
          <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-line py-3">
            <span><strong className="block text-lg">{t.docs.kinds[d.kind as keyof typeof t.docs.kinds]}</strong>
              <span className={d.status === 'rejected' ? 'font-medium text-danger' : ''}>{t.docs.status[d.status]}{d.note && `: ${d.note}`}</span></span>
            <span className="flex gap-3">
              {d.link && <a href={d.link} target="_blank" rel="noreferrer" className={buttonClass('plain')}>{t.docs.open}</a>}
              {d.status !== 'accepted' && <Button tone="danger" aria-label={`${t.docs.remove}: ${t.docs.kinds[d.kind as keyof typeof t.docs.kinds]}`} onClick={() => { setProblem(''); api('DELETE', `/v1/provider/documents/${d.id}`).then(reload, (e: ApiError) => { setProblem(e.message); reload() }) }}>{t.docs.remove}</Button>}
            </span>
          </li>
        ))}</ul>
      )}
      {problem && <div className="mb-4"><Problem message={problem} /></div>}
      <div className="grid items-end gap-4 sm:grid-cols-2">
        <Select label={t.docs.kind} options={t.docs.kinds} value={kind} onChange={(e) => setKind(e.target.value)} />
        <PhotoButton label={t.docs.add} bucket="provider-documents" onPath={async (path) => { await api('POST', '/v1/provider/documents', { kind, path }); reload() }} />
      </div>
    </Panel>
  )
}
