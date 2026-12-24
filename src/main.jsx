import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import './styles.css'

const CAPP_API = (import.meta.env.VITE_CAPP_API || '/api').replace(/\/$/, '')
const EDITOR_API = (import.meta.env.VITE_EDITOR_API || '/editor-api').replace(/\/$/, '')
const JOBS_KEY = 'cwap.jobs.v1'
const DEFAULT_Z = '0.42'
const MODEL_COLORS = ['#4d8b82', '#d97868', '#d8a451', '#7b75b5', '#6c9dca', '#b56e99', '#86a960', '#cf8f50']

function cappUrl(path) { return `${CAPP_API}${path}` }
function editorUrl(path) { return `${EDITOR_API}${path}` }

function readStoredJobs() {
  try {
    const value = JSON.parse(localStorage.getItem(JOBS_KEY) || '[]')
    return Array.isArray(value) ? value : []
  } catch {
    return []
  }
}

function saveStoredJobs(jobs) {
  try { localStorage.setItem(JOBS_KEY, JSON.stringify(jobs)) } catch { /* Storage is optional. */ }
}

function navigate(path) {
  window.history.pushState({}, '', path)
  window.dispatchEvent(new Event('cwap:navigate'))
  window.scrollTo({ top: 0, behavior: 'smooth' })
}

function useLocation() {
  const [path, setPath] = useState(window.location.pathname)
  useEffect(() => {
    const update = () => setPath(window.location.pathname)
    window.addEventListener('popstate', update)
    window.addEventListener('cwap:navigate', update)
    return () => {
      window.removeEventListener('popstate', update)
      window.removeEventListener('cwap:navigate', update)
    }
  }, [])
  return path
}

function parseRoute(path) {
  const parts = path.split('/').filter(Boolean)
  if (parts[0] === 'results' && parts[1]) return { type: 'results', jobId: parts[1], tab: parts[2] || '3d' }
  if (parts[0] === 'editor' && parts[1]) return { type: 'editor', jobId: parts[1] }
  return { type: parts[0] || 'home' }
}

async function readError(response) {
  let message = `Request failed (${response.status})`
  try {
    const payload = await response.json()
    message = payload.detail || message
  } catch { /* Keep the HTTP status when the server returned no JSON. */ }
  return message
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, { cache: 'no-store', ...options })
  if (!response.ok) throw new Error(await readError(response))
  return response.json()
}

function authHeaders(job) {
  return { Authorization: `Bearer ${job.job_token}` }
}

function formatDate(value) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function formatBytes(value) {
  if (!value) return ''
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}

function parseCsv(text) {
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if (character === '"' && text[index + 1] === '"' && quoted) {
      cell += '"'
      index += 1
    } else if (character === '"') {
      quoted = !quoted
    } else if (character === ',' && !quoted) {
      row.push(cell)
      cell = ''
    } else if ((character === '\n' || character === '\r') && !quoted) {
      if (character === '\r' && text[index + 1] === '\n') index += 1
      row.push(cell)
      if (row.some((value) => value !== '')) rows.push(row)
      row = []
      cell = ''
    } else {
      cell += character
    }
  }
  if (cell || row.length) {
    row.push(cell)
    rows.push(row)
  }
  if (!rows.length) return []
  const headers = rows.shift()
  return rows.map((values) => Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ''])))
}

function statusLabel(status) {
  const labels = { metadata: 'Inspecting upload', cmap: 'Running CMap', ctransformer: 'Running CTransformer', cshaper: 'Running CShaper', embsam: 'Running EmbSAM', gltf: 'Building glTF' }
  return labels[status?.stage] || status?.stage || 'Preparing job'
}

function Icon({ children }) { return <span className="nav-icon" aria-hidden="true">{children}</span> }

function Header({ route }) {
  const isResult = route.type === 'results' || route.type === 'editor'
  return (
    <header className="site-header">
      <button className="wordmark" type="button" onClick={() => navigate('/')} aria-label="CWap home">
        <span className="wordmark-mark">C</span><span>CWap</span>
      </button>
      <nav className="main-nav" aria-label="Main navigation">
        <button className={route.type === 'introduction' ? 'active' : ''} type="button" onClick={() => navigate('/introduction')}>Introduction</button>
        <button className={route.type === 'jobs' ? 'active' : ''} type="button" onClick={() => navigate('/jobs')}>Jobs</button>
        <button className={route.type === 'help' ? 'active' : ''} type="button" onClick={() => navigate('/help')}>Help</button>
      </nav>
      <span className="header-context">{isResult ? 'Result workspace' : 'Cellular workflow'}</span>
    </header>
  )
}

function HomePage() {
  return <main className="home-page page-wrap"><div className="home-card"><p className="kicker">CWap</p><h1>CWap</h1></div></main>
}

function IntroductionPage() {
  return <main className="blank-page page-wrap" aria-label="Introduction"><div /></main>
}

function HelpPage() {
  return (
    <main className="page-wrap narrow-page">
      <p className="kicker">Support</p>
      <h1>Help</h1>
      <p className="lead">CWap submits image stacks to Capp and keeps the job credentials in this browser. Save the job ID if you need to recover a job after clearing browser storage.</p>
      <div className="help-grid">
        <article><span className="step-number">01</span><h3>Submit</h3><p>Choose a model, upload the TIFF ZIP, and set the XY and Z spacing or use the TIFF metadata.</p></article>
        <article><span className="step-number">02</span><h3>Correct</h3><p>Use the 3D result view to hide unwanted cells and save a corrected segmentation.</p></article>
        <article><span className="step-number">03</span><h3>Analyse</h3><p>Run contacts, nuclei, or morphology after correction. These actions use the latest segmentation.</p></article>
      </div>
    </main>
  )
}

function ModelChoice({ model, setModel }) {
  const choices = [
    ['CTransformer', 'CT', 'TIFF ZIP'], ['CShaper', 'CS', 'TIFF ZIP'], ['CMap', 'CM', 'TIFF ZIP + CSV'], ['EmbSAM', 'ES', 'TIFF ZIP + CSV'],
  ]
  return <div className="model-choice">{choices.map(([value, mark, note]) => (
    <button type="button" key={value} className={model === value ? 'model-card selected' : 'model-card'} onClick={() => setModel(value)}>
      <span className="model-mark">{mark}</span><span><strong>{value}</strong><small>{note}</small></span><b>{model === value ? '✓' : ''}</b>
    </button>
  ))}</div>
}

function ProgressBar({ status }) {
  const percent = Math.max(0, Math.min(100, Number(status?.percent || 0)))
  return <div className="progress-wrap"><div className="progress-bar"><span style={{ width: `${percent}%` }} /></div><div className="progress-meta"><strong>{Math.round(percent)}%</strong><span>{status?.stage_progress?.stage || status?.status || 'waiting'}</span></div></div>
}

function JobsPage() {
  const [jobs, setJobs] = useState(readStoredJobs)
  const [statuses, setStatuses] = useState({})
  const [model, setModel] = useState('CTransformer')
  const [zipFile, setZipFile] = useState(null)
  const [csvFile, setCsvFile] = useState(null)
  const [sample, setSample] = useState('')
  const [timepoint, setTimepoint] = useState('')
  const [xy, setXy] = useState('')
  const [z, setZ] = useState(DEFAULT_Z)
  const [xyMetadata, setXyMetadata] = useState(false)
  const [zMetadata, setZMetadata] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [lookup, setLookup] = useState('')

  useEffect(() => saveStoredJobs(jobs), [jobs])

  useEffect(() => {
    let stopped = false
    async function poll() {
      const results = await Promise.allSettled(jobs.map(async (job) => {
        const status = await requestJson(cappUrl(job.status_url), { headers: authHeaders(job) })
        return [job.job_id, status]
      }))
      if (stopped) return
      const next = {}
      results.forEach((result) => { if (result.status === 'fulfilled') next[result.value[0]] = result.value[1] })
      setStatuses((current) => ({ ...current, ...next }))
    }
    poll()
    const timer = window.setInterval(poll, 1600)
    return () => { stopped = true; window.clearInterval(timer) }
  }, [jobs])

  const needsCsv = model === 'CMap' || model === 'EmbSAM'
  const validSpacing = (fromMetadata, value) => fromMetadata || (value !== '' && Number.isFinite(Number(value)) && Number(value) > 0)
  const canSubmit = Boolean(zipFile) && (!needsCsv || Boolean(csvFile)) && validSpacing(xyMetadata, xy) && validSpacing(zMetadata, z)

  async function submit(event) {
    event.preventDefault()
    if (!canSubmit || busy) return
    setBusy(true)
    setError('')
    try {
      const form = new FormData()
      form.append('membrane', zipFile)
      form.append('method', model)
      if (csvFile) form.append('tracing', csvFile)
      if (sample.trim()) form.append('sample', sample.trim())
      if (timepoint !== '') form.append('timepoint', timepoint)
      form.append('xy_from_metadata', String(xyMetadata))
      form.append('z_from_metadata', String(zMetadata))
      if (!xyMetadata) form.append('xy_spacing_um', xy)
      if (!zMetadata) form.append('z_spacing_um', z)
      const created = await requestJson(cappUrl('/jobs'), { method: 'POST', body: form })
      const job = { ...created, method: model, created_at: new Date().toISOString(), sample: sample.trim() || zipFile.name }
      const next = [job, ...jobs.filter((item) => item.job_id !== job.job_id)]
      setJobs(next)
      setZipFile(null)
      setCsvFile(null)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  function openLookup(event) {
    event.preventDefault()
    if (lookup.trim()) navigate(`/results/${lookup.trim()}/3d`)
  }

  async function cancelJob(job) {
    try {
      await requestJson(cappUrl(`${job.status_url}/cancel`), { method: 'POST', headers: authHeaders(job) })
      const status = await requestJson(cappUrl(job.status_url), { headers: authHeaders(job) })
      setStatuses((current) => ({ ...current, [job.job_id]: status }))
    } catch (requestError) {
      setError(requestError.message)
    }
  }

  function forgetJob(jobId) {
    setJobs((current) => current.filter((item) => item.job_id !== jobId))
    setStatuses((current) => { const next = { ...current }; delete next[jobId]; return next })
  }

  return (
    <main className="page-wrap jobs-page">
      <div className="page-heading"><div><p className="kicker">Workspace</p><h1>Jobs</h1><p className="lead">Submit a stack, follow Capp’s progress, and open a result when it is ready.</p></div><span className="server-dot"><i /> Capp online</span></div>
      <div className="jobs-layout">
        <section className="panel submit-panel">
          <div className="panel-heading"><div><span className="eyebrow">New job</span><h2>Run a model</h2></div><span className="panel-index">01</span></div>
          <form onSubmit={submit}>
            <label className="field-label">Model</label><ModelChoice model={model} setModel={setModel} />
            <FileField label="Membrane TIFF ZIP" value={zipFile} accept=".zip,application/zip" onChange={setZipFile} required />
            {needsCsv && <FileField label="Tracing CSV" value={csvFile} accept=".csv,text/csv" onChange={setCsvFile} required />}
            <div className="two-fields"><Field label="Sample" value={sample} onChange={setSample} placeholder="Optional sample name" /><Field label="Timepoint" value={timepoint} onChange={setTimepoint} placeholder="Optional" type="number" /></div>
            <div className="spacing-box"><div><label className="field-label">Acquisition spacing</label><p>Micrometers. User values are used before TIFF metadata.</p></div><div className="two-fields"><SpacingField label="XY µm / pixel" value={xy} setValue={setXy} metadata={xyMetadata} setMetadata={setXyMetadata} placeholder="Enter XY" /><SpacingField label="Z µm / plane" value={z} setValue={setZ} metadata={zMetadata} setMetadata={setZMetadata} /></div></div>
            <button className="primary-button" type="submit" disabled={!canSubmit || busy}>{busy ? 'Submitting…' : `Run ${model}`}</button>
          </form>
          {error && <div className="error-box">{error}</div>}
        </section>
        <section className="panel jobs-list-panel">
          <div className="panel-heading"><div><span className="eyebrow">Saved in this browser</span><h2>My jobs</h2></div><span className="panel-index">02</span></div>
          <div className="cookie-note">No registration required. This browser stores your Capp job token locally. Keep the job ID if you clear browser storage.</div>
          <form className="lookup-form" onSubmit={openLookup}><input value={lookup} onChange={(event) => setLookup(event.target.value)} placeholder="Look up a job ID" aria-label="Job ID" /><button type="submit">Open</button></form>
          <div className="job-list">{jobs.length === 0 ? <div className="empty-state"><strong>No jobs yet</strong><span>Submit a TIFF ZIP to begin.</span></div> : jobs.map((job) => <JobRow key={job.job_id} job={job} status={statuses[job.job_id]} onCancel={cancelJob} onForget={forgetJob} />)}</div>
        </section>
      </div>
    </main>
  )
}

function Field({ label, value, onChange, placeholder, type = 'text' }) { return <label className="field"><span>{label}</span><input type={type} value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} /></label> }
function FileField({ label, value, accept, onChange, required }) { return <label className={`file-field ${value ? 'selected' : ''}`}><input type="file" accept={accept} required={required} onChange={(event) => onChange(event.target.files?.[0] || null)} /><span className="file-symbol">↑</span><span><strong>{value ? value.name : `Choose ${label}`}</strong><small>{value ? formatBytes(value.size) : 'ZIP files are inspected before running'}</small></span></label> }
function SpacingField({ label, value, setValue, metadata, setMetadata, placeholder }) { return <label className="spacing-field"><span>{label}</span><input type="number" min="0" step="any" value={value} disabled={metadata} onChange={(event) => setValue(event.target.value)} placeholder={placeholder} /><small><input type="checkbox" checked={metadata} onChange={(event) => setMetadata(event.target.checked)} /> Use TIFF metadata</small></label> }

function JobRow({ job, status, onCancel, onForget }) {
  const state = status || { status: 'queued', percent: 0 }
  const terminal = ['completed', 'failed', 'cancelled'].includes(state.status)
  return <article className="job-row"><div className="job-row-top"><div><span className="job-method">{job.method}</span><strong>{job.sample || 'Untitled sample'}</strong><code>{job.job_id}</code></div><span className={`status-badge ${state.status}`}>{state.status}</span></div>{!terminal && <ProgressBar status={state} />}{state.status === 'failed' && <p className="row-error">{state.error || 'The job failed.'}</p>}<div className="job-row-bottom"><span>{formatDate(job.created_at)}</span><div className="job-row-actions">{!terminal && <button type="button" onClick={() => onCancel(job)}>Cancel</button>}{state.status === 'completed' && <button type="button" onClick={() => navigate(`/results/${job.job_id}/3d`)}>View results <span>↗</span></button>}<button type="button" onClick={() => onForget(job.job_id)}>Forget</button></div></div></article>
}

function ResultNav({ jobId, tab }) {
  const links = [['3d', '3D'], ['contacts', 'Contact network'], ['nuclei', 'Nuclei'], ['charts', 'Charts']]
  return <nav className="result-nav">{links.map(([value, label]) => <button key={value} className={tab === value ? 'active' : ''} type="button" onClick={() => navigate(`/results/${jobId}/${value}`)}>{label}</button>)}<span /><button type="button" onClick={() => navigate(`/editor/${jobId}`)}>Publication editor ↗</button></nav>
}

function ResultsPage({ jobId, tab }) {
  const [jobs] = useState(readStoredJobs)
  const job = jobs.find((item) => item.job_id === jobId)
  const [status, setStatus] = useState(null)
  const [editorInfo, setEditorInfo] = useState(null)
  const [correction, setCorrection] = useState({ status: 'idle' })
  const [error, setError] = useState('')

  async function refresh() {
    if (job) {
      try { setStatus(await requestJson(cappUrl(job.status_url), { headers: authHeaders(job) })) } catch (requestError) { setError(requestError.message) }
    }
    try {
      const info = await requestJson(editorUrl(`/jobs/${jobId}`))
      setEditorInfo(info)
      setCorrection(info.correction || { status: 'idle' })
    } catch (requestError) {
      if (!job) setError(requestError.message)
    }
  }

  useEffect(() => {
    refresh()
    const timer = window.setInterval(refresh, 2500)
    return () => window.clearInterval(timer)
  }, [jobId, job?.job_token])

  if (!job) return <main className="page-wrap narrow-page"><div className="error-box">This job is not saved in this browser. Enter the job ID in Jobs on the same browser that submitted it.</div><button className="secondary-button" type="button" onClick={() => navigate('/jobs')}>Back to Jobs</button></main>
  const corrected = correction.status === 'completed'
  return <main className="page-wrap result-page"><div className="result-heading"><div><p className="kicker">Result workspace</p><h1>{editorInfo?.sample || job.sample || 'CWap result'}</h1><div className="result-meta"><span className="method-tag">{status?.method || job.method}</span><code>{jobId}</code><span>{corrected ? 'Using segCell.Cor.nii.gz' : 'Using segCell.nii.gz'}</span></div></div><span className={`status-badge ${status?.status || 'queued'}`}>{status?.status || 'loading'}</span></div><ResultNav jobId={jobId} tab={tab} /><div className="result-source-note"><span className="source-dot" /> All analyses use {corrected ? <strong>segCell.Cor.nii.gz</strong> : <strong>segCell.nii.gz</strong>}. Save a correction in 3D to make the corrected segmentation the analysis source.</div>{error && <div className="error-box">{error}</div>}{tab === '3d' && <ThreePage job={job} status={status} editorInfo={editorInfo} correction={correction} setCorrection={setCorrection} onRefresh={refresh} />}{tab === 'contacts' && <ContactsPage job={job} status={status} corrected={corrected} />}{tab === 'nuclei' && <NucleiPage job={job} status={status} corrected={corrected} />}{tab === 'charts' && <ChartsPage job={job} status={status} corrected={corrected} />}</main>
}

function ThreePage({ job, status, editorInfo, correction, setCorrection, onRefresh }) {
  const [hidden, setHidden] = useState(new Set())
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const corrected = correction.status === 'completed'
  const labels = editorInfo?.labels || []
  const labelsByVoxelCount = useMemo(
    () => [...labels].sort((left, right) => left.voxelCount - right.voxelCount || left.label - right.label),
    [labels],
  )
  const colorIndexByLabel = useMemo(
    () => new Map([...labels].sort((left, right) => left.label - right.label).map((cell, index) => [cell.label, index])),
    [labels],
  )
  const modelUrl = editorUrl(`/jobs/${job.job_id}/${corrected ? 'corrected-model' : 'model'}`)
  function toggle(label) { setHidden((current) => { const next = new Set(current); if (next.has(label)) next.delete(label); else next.add(label); return next }) }
  async function saveCorrection() {
    if (!hidden.size) return
    setSaving(true); setError('')
    try {
      const state = await requestJson(editorUrl(`/jobs/${job.job_id}/correction`), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ remove_labels: [...hidden] }) })
      setCorrection(state)
      const timer = window.setInterval(async () => {
        try {
          const next = await requestJson(editorUrl(`/jobs/${job.job_id}/correction`))
          setCorrection(next)
          if (['completed', 'failed'].includes(next.status)) { window.clearInterval(timer); setSaving(false); if (next.status === 'completed') { setHidden(new Set()); await onRefresh() } else setError(next.error || 'Correction failed.') }
        } catch (requestError) { window.clearInterval(timer); setSaving(false); setError(requestError.message) }
      }, 1000)
    } catch (requestError) { setSaving(false); setError(requestError.message) }
  }
  return <div className="viewer-layout"><section className="panel viewer-panel"><div className="viewer-toolbar"><div><span className="eyebrow">3D review</span><h2>Cell segmentation</h2></div><button className="secondary-button" type="button" onClick={() => navigate(`/editor/${job.job_id}`)}>Open publication editor</button></div>{status?.status !== 'completed' ? <div className="viewer-empty"><strong>{statusLabel(status)}</strong><span>3D review will be available after Capp completes the segmentation.</span></div> : <ThreeViewer modelUrl={modelUrl} hiddenLabels={hidden} />}</section><section className="panel label-panel"><div className="panel-heading"><div><span className="eyebrow">Segmentation labels</span><h2>Keep or remove</h2></div><span className="cell-count">{labels.length} cells</span></div><p className="panel-copy">Uncheck a cell to preview it as transparent. Saving starts a new corrected segmentation and makes it the source for every analysis page.</p><div className="label-list">{labelsByVoxelCount.map((cell) => <label className={hidden.has(cell.label) ? 'label-row faded' : 'label-row'} key={cell.label}><input type="checkbox" checked={!hidden.has(cell.label)} onChange={() => toggle(cell.label)} /><span className="cell-swatch" style={{ background: MODEL_COLORS[colorIndexByLabel.get(cell.label) % MODEL_COLORS.length] }} /><span><strong>{cell.name}</strong><small>Label {cell.label} · {cell.voxelCount.toLocaleString()} voxels</small></span></label>)}</div><div className="label-actions"><span>{hidden.size ? `${hidden.size} selected for removal` : 'No cells selected'}</span><button className="primary-button" type="button" disabled={!hidden.size || saving || labels.length - hidden.size < 1} onClick={saveCorrection}>{saving ? 'Saving correction…' : 'Save corrected segmentation'}</button></div>{error && <div className="error-box">{error}</div>}</section></div>
}

function ThreeViewer({ modelUrl, hiddenLabels = new Set(), colorOverrides = {}, opacity = 1, controlsRef }) {
  const mountRef = useRef(null)
  const partsRef = useRef([])
  const sceneRef = useRef(null)
  useEffect(() => {
    const host = mountRef.current
    if (!host) return undefined
    const scene = new THREE.Scene()
    scene.background = new THREE.Color('#eef1ed')
    const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 1800)
    camera.position.set(180, -250, 210)
    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.setSize(host.clientWidth, host.clientHeight)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    host.replaceChildren(renderer.domElement)
    scene.add(new THREE.HemisphereLight('#ffffff', '#899995', 2.3))
    const key = new THREE.DirectionalLight('#ffffff', 2.6); key.position.set(100, -80, 180); scene.add(key)
    const fill = new THREE.DirectionalLight('#bfdcd7', 1.3); fill.position.set(-120, 80, 20); scene.add(fill)
    const floor = new THREE.GridHelper(380, 19, '#c4ceca', '#dce2df'); floor.material.transparent = true; floor.material.opacity = 0.35; scene.add(floor)
    const loader = new GLTFLoader()
    const controller = new AbortController()
    let root = null
    let frame = 0
    let active = true
    const applyCamera = () => {
      if (!root) return
      const box = new THREE.Box3().setFromObject(root)
      const center = box.getCenter(new THREE.Vector3())
      root.position.sub(center)
      const centered = new THREE.Box3().setFromObject(root)
      const sphere = centered.getBoundingSphere(new THREE.Sphere())
      const distance = Math.max(sphere.radius * 2.7, 1)
      camera.position.set(distance * 0.72, -distance, distance * 0.72)
      camera.lookAt(0, 0, 0)
      camera.near = Math.max(distance / 1000, 0.01); camera.far = distance * 12; camera.updateProjectionMatrix()
      floor.position.y = centered.min.y - sphere.radius * 0.08
    }
    const resize = () => { if (!host.clientWidth || !host.clientHeight) return; camera.aspect = host.clientWidth / host.clientHeight; camera.updateProjectionMatrix(); renderer.setSize(host.clientWidth, host.clientHeight) }
    const render = () => { if (!active) return; frame = requestAnimationFrame(render); renderer.render(scene, camera) }
    fetch(modelUrl, { signal: controller.signal }).then((response) => { if (!response.ok) throw new Error('Could not load the glTF model.'); return response.arrayBuffer() }).then((buffer) => loader.parseAsync(buffer, '')).then((gltf) => {
      if (!active) return
      root = gltf.scene
      root.rotation.x = Math.PI / 2
      const parts = []
      root.traverse((node) => {
        if (!node.isMesh) return
        let parent = node
        while (parent && parent.userData.segmentationLabel == null) parent = parent.parent
        if (!parent) return
        const label = Number(parent.userData.segmentationLabel)
        const original = Array.isArray(node.material) ? node.material : [node.material]
        const materials = original.map((material) => { const copy = material.clone(); copy.side = THREE.DoubleSide; copy.transparent = true; copy.depthWrite = true; return copy })
        node.material = Array.isArray(node.material) ? materials : materials[0]
        parts.push({ node, label, materials })
      })
      partsRef.current = parts
      scene.add(root); sceneRef.current = { scene, root, camera, renderer, reset: applyCamera }
      applyCamera(); resize(); render()
      if (controlsRef) controlsRef.current = { root, reset: applyCamera, scene }
    }).catch((error) => { if (active) host.dataset.error = error.message }).finally(() => { if (active) host.classList.add('loaded') })
    const pointer = { x: 0, y: 0, down: false }
    const onDown = (event) => { pointer.x = event.clientX; pointer.y = event.clientY; pointer.down = true }
    const onMove = (event) => { if (!pointer.down || !root) return; root.rotation.z += (event.clientX - pointer.x) * 0.008; root.rotation.x += (event.clientY - pointer.y) * 0.008; pointer.x = event.clientX; pointer.y = event.clientY }
    const onUp = () => { pointer.down = false }
    const onWheel = (event) => { event.preventDefault(); if (!root) return; const distance = camera.position.length() * (event.deltaY > 0 ? 1.08 : 0.92); camera.position.setLength(Math.max(distance, 1)); camera.lookAt(0, 0, 0) }
    renderer.domElement.addEventListener('pointerdown', onDown); window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', onUp); renderer.domElement.addEventListener('wheel', onWheel, { passive: false })
    const observer = new ResizeObserver(resize); observer.observe(host)
    return () => { active = false; controller.abort(); cancelAnimationFrame(frame); observer.disconnect(); renderer.domElement.removeEventListener('pointerdown', onDown); window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); renderer.domElement.removeEventListener('wheel', onWheel); renderer.dispose(); if (controlsRef) controlsRef.current = null }
  }, [modelUrl])
  useEffect(() => { partsRef.current.forEach(({ node, label, materials }) => { const hidden = hiddenLabels.has(label); const override = colorOverrides[label]; materials.forEach((material) => { if (override?.color) material.color.set(override.color); material.opacity = hidden ? 0.14 : Math.max(0.05, Number(override?.opacity ?? opacity)); material.depthWrite = !hidden }) }) }, [hiddenLabels, colorOverrides, opacity])
  return <div className="viewer-canvas"><div className="viewer-hint">Drag to orbit · Scroll to zoom</div><div className="viewer-loading">Loading model…</div><div ref={mountRef} className="three-mount" /></div>
}

function useOperation(job, operation, initial) {
  const [state, setState] = useState(initial || { status: 'not_requested' })
  const [error, setError] = useState('')
  const endpoint = `${job.status_url}/${operation}`
  useEffect(() => { setState(initial || { status: 'not_requested' }) }, [job.job_id, operation, initial?.status])
  useEffect(() => {
    let stopped = false
    if (!['queued', 'running'].includes(state.status)) return undefined
    async function poll() { try { const next = await requestJson(cappUrl(endpoint), { headers: authHeaders(job) }); if (!stopped) setState(next) } catch (requestError) { if (!stopped) setError(requestError.message) } }
    poll(); const timer = window.setInterval(poll, 1000)
    return () => { stopped = true; window.clearInterval(timer) }
  }, [state.status, endpoint, job.job_token])
  async function trigger() { setError(''); try { const next = await requestJson(cappUrl(endpoint), { method: 'POST', headers: authHeaders(job) }); setState(next) } catch (requestError) { setError(requestError.message) } }
  return { state, error, trigger }
}

function downloadBlob(blob, filename) { const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = filename; link.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000) }
async function downloadArtifact(job, artifact, filename) { const response = await fetch(cappUrl(`${job.status_url}/files/${artifact}`), { headers: authHeaders(job) }); if (!response.ok) throw new Error(await readError(response)); downloadBlob(await response.blob(), filename) }
async function fetchArtifactText(job, artifact) { const response = await fetch(cappUrl(`${job.status_url}/files/${artifact}`), { headers: authHeaders(job), cache: 'no-store' }); if (!response.ok) throw new Error(await readError(response)); return response.text() }

function AnalysisHeader({ eyebrow, title, description, action, busy }) { return <div className="analysis-heading"><div><span className="eyebrow">{eyebrow}</span><h2>{title}</h2><p>{description}</p></div>{action && <button className="primary-button compact-button" type="button" onClick={action.onClick} disabled={busy || action.disabled}>{busy ? 'Running…' : action.label}</button>}</div> }

function ContactsPage({ job, status }) {
  const operation = job.method === 'CMap' ? 'cmap-contacts' : 'contacts'
  const initial = status?.[job.method === 'CMap' ? 'cmap_contacts' : 'contacts']
  const { state, error, trigger } = useOperation(job, operation, initial)
  const [rows, setRows] = useState([])
  const [tableError, setTableError] = useState('')
  useEffect(() => { if (state.status !== 'completed') return; const artifact = job.method === 'CMap' ? 'cmap_contact_areas' : 'contact_pairs'; fetchArtifactText(job, artifact).then((text) => setRows(parseCsv(text))).catch((requestError) => setTableError(requestError.message)) }, [state.status, job.job_id])
  const nodes = useMemo(() => { const set = new Set(); rows.forEach((row) => { set.add(row.LabelA || row.labelA); set.add(row.LabelB || row.labelB) }); return [...set].filter(Boolean).slice(0, 24) }, [rows])
  const edgeValues = rows.slice(0, 40)
  return <section className="analysis-section"><AnalysisHeader eyebrow="Contact network" title="Cell contacts" description="Calculate contact geometry from the current segmentation and inspect the resulting cell-pair table." action={{ label: state.status === 'completed' ? 'Re-run contact analysis' : 'Run contact analysis', onClick: trigger }} busy={['queued', 'running'].includes(state.status)} /><div className="analysis-status"><span className={`status-dot ${state.status}`} /><strong>{state.status === 'not_requested' ? 'Analysis has not run' : state.status}</strong>{state.contact_pair_count != null && <span>{state.contact_pair_count} contact pairs</span>}{state.contact_voxel_count != null && <span>{state.contact_voxel_count.toLocaleString()} contact voxels</span>}</div>{(error || state.error || tableError) && <div className="error-box">{error || state.error || tableError}</div>}{['queued', 'running'].includes(state.status) && <ProgressBar status={state} />}{state.status === 'completed' && <><div className="network-card"><div className="network-caption"><span>Network preview</span><small>{nodes.length} visible nodes · {rows.length} edges</small></div><NetworkSvg nodes={nodes} edges={edgeValues} /></div><div className="table-card"><div className="table-caption"><span>Contact table</span><button className="text-button" type="button" onClick={() => downloadArtifact(job, job.method === 'CMap' ? 'cmap_contact_areas' : 'contact_pairs', job.method === 'CMap' ? 'contact_areas.csv' : 'contact_pairs.csv')}>Download CSV</button></div><DataTable rows={rows} /></div></>}</section>
}

function NetworkSvg({ nodes, edges }) {
  const width = 760; const height = 330; const center = { x: width / 2, y: height / 2 }; const radius = Math.min(width, height) * 0.34; const positions = Object.fromEntries(nodes.map((node, index) => { const angle = (Math.PI * 2 * index) / Math.max(nodes.length, 1) - Math.PI / 2; return [node, { x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius }] }))
  return <svg className="network-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Contact network preview"><g className="network-edges">{edges.map((edge, index) => { const a = positions[edge.LabelA || edge.labelA]; const b = positions[edge.LabelB || edge.labelB]; return a && b ? <line key={index} x1={a.x} y1={a.y} x2={b.x} y2={b.y} /> : null })}</g><g>{nodes.map((node) => <g key={node} transform={`translate(${positions[node].x} ${positions[node].y})`}><circle r="15" /><text y="4">{node}</text></g>)}</g></svg>
}

function DataTable({ rows }) {
  if (!rows.length) return <div className="empty-state"><strong>No rows returned</strong></div>
  const columns = Object.keys(rows[0]).slice(0, 8)
  return <div className="table-scroll"><table><thead><tr>{columns.map((column) => <th key={column}>{column.replaceAll('_', ' ')}</th>)}</tr></thead><tbody>{rows.slice(0, 100).map((row, index) => <tr key={index}>{columns.map((column) => <td key={column}>{row[column]}</td>)}</tr>)}</tbody></table>{rows.length > 100 && <div className="table-foot">Showing 100 of {rows.length} rows</div>}</div>
}

function NucleiPage({ job, status }) {
  const { state, error, trigger } = useOperation(job, 'nuclei', status?.nuclei)
  const [locations, setLocations] = useState([])
  const [modelUrl, setModelUrl] = useState('')
  const [tableError, setTableError] = useState('')
  useEffect(() => { if (state.status !== 'completed') return; fetchArtifactText(job, 'nuclei_locations').then((text) => setLocations(parseCsv(text))).catch((requestError) => setTableError(requestError.message)); fetch(cappUrl(`${job.status_url}/files/nuclei_gltf`), { headers: authHeaders(job) }).then((response) => response.ok ? response.blob() : Promise.reject(new Error('Nuclei glTF is unavailable.'))).then((blob) => { const url = URL.createObjectURL(blob); setModelUrl((previous) => { if (previous) URL.revokeObjectURL(previous); return url }) }).catch((requestError) => setTableError(requestError.message)) }, [state.status, job.job_id])
  useEffect(() => () => { if (modelUrl) URL.revokeObjectURL(modelUrl) }, [modelUrl])
  const supported = ['CTransformer', 'CShaper'].includes(job.method)
  return <section className="analysis-section"><AnalysisHeader eyebrow="Pseudo-nuclei" title="Nuclei locations" description={supported ? 'Generate pseudo-nuclei from the current corrected segmentation, then inspect the location table and glTF.' : 'Pseudo-nuclei analysis is available for CTransformer and CShaper jobs.'} action={supported ? { label: state.status === 'completed' ? 'Re-run nuclei analysis' : 'Run nuclei analysis', onClick: trigger } : null} busy={['queued', 'running'].includes(state.status)} /><div className="analysis-status"><span className={`status-dot ${state.status}`} /><strong>{supported ? state.status : 'Unavailable for this model'}</strong>{state.nucleus_count != null && <span>{state.nucleus_count} nuclei detected</span>}</div>{(error || state.error || tableError) && <div className="error-box">{error || state.error || tableError}</div>}{['queued', 'running'].includes(state.status) && <ProgressBar status={state} />}{state.status === 'completed' && <><div className="nuclei-grid"><div className="panel nuclei-viewer"><div className="mini-heading"><span>Location model</span><small>Drag to orbit · scroll to zoom</small></div>{modelUrl ? <ThreeViewer modelUrl={modelUrl} /> : <div className="viewer-empty">Loading nuclei model…</div>}</div><div className="panel table-card"><div className="table-caption"><span>Location table</span><div className="table-actions"><button className="text-button" type="button" onClick={() => downloadArtifact(job, 'nuclei_locations', 'nuclei_locations.csv')}>CSV</button><button className="text-button" type="button" onClick={() => downloadArtifact(job, 'pseudo_nuclei', 'pseudoRawNuc.nii.gz')}>NIfTI</button></div></div><DataTable rows={locations} /></div></div></>}</section>
}

function ChartsPage({ job, status }) {
  const { state, error, trigger } = useOperation(job, 'shape-descriptors', status?.shape_descriptors)
  const [rows, setRows] = useState([])
  const [metric, setMetric] = useState('VolumeUm3')
  const [tableError, setTableError] = useState('')
  useEffect(() => { if (state.status !== 'completed') return; fetchArtifactText(job, 'shape_descriptors').then((text) => setRows(parseCsv(text))).catch((requestError) => setTableError(requestError.message)) }, [state.status, job.job_id])
  const metrics = ['VolumeUm3', 'SurfaceAreaUm2', 'GeneralSphericity', 'ElongationRatio']
  const numeric = rows.map((row) => ({ label: row.SegmentationLabel, value: Number(row[metric]) })).filter((row) => Number.isFinite(row.value)).sort((a, b) => b.value - a.value).slice(0, 18)
  const max = Math.max(...numeric.map((row) => row.value), 1)
  const average = numeric.length ? numeric.reduce((sum, row) => sum + row.value, 0) / numeric.length : 0
  return <section className="analysis-section"><AnalysisHeader eyebrow="Morphology" title="Shape descriptors" description="Calculate calibrated morphology statistics from the current segmentation and compare cells with a compact view." action={{ label: state.status === 'completed' ? 'Re-run morphology' : 'Calculate morphology', onClick: trigger }} busy={['queued', 'running'].includes(state.status)} /><div className="analysis-status"><span className={`status-dot ${state.status}`} /><strong>{state.status === 'not_requested' ? 'Analysis has not run' : state.status}</strong>{rows.length > 0 && <span>{rows.length} cells measured</span>}</div>{(error || state.error || tableError) && <div className="error-box">{error || state.error || tableError}</div>}{['queued', 'running'].includes(state.status) && <ProgressBar status={state} />}{state.status === 'completed' && <><div className="metric-strip"><div><span>Cells</span><strong>{rows.length}</strong></div><div><span>Mean {metric.replace('Um3', ' µm³').replace('Um2', ' µm²')}</span><strong>{average.toFixed(2)}</strong></div><div><span>Largest cell</span><strong>{numeric[0]?.label || '—'}</strong></div><label><span>Chart metric</span><select value={metric} onChange={(event) => setMetric(event.target.value)}>{metrics.map((item) => <option key={item} value={item}>{item}</option>)}</select></label></div><div className="chart-card"><div className="chart-bars">{numeric.map((row) => <div className="bar-row" key={row.label}><span>{row.label}</span><div><i style={{ width: `${(row.value / max) * 100}%` }} /></div><strong>{row.value.toFixed(1)}</strong></div>)}</div></div><div className="table-card"><div className="table-caption"><span>Morphology table</span><button className="text-button" type="button" onClick={() => downloadArtifact(job, 'shape_descriptors', 'shape_descriptors.csv')}>Download CSV</button></div><DataTable rows={rows} /></div></>}</section>
}

function EditorPage({ jobId }) {
  const [jobs] = useState(readStoredJobs)
  const job = jobs.find((item) => item.job_id === jobId)
  const [info, setInfo] = useState(null)
  const [correction, setCorrection] = useState(null)
  const [selected, setSelected] = useState('')
  const [overrides, setOverrides] = useState({})
  const controlsRef = useRef(null)
  const [globalOpacity, setGlobalOpacity] = useState(1)
  useEffect(() => { requestJson(editorUrl(`/jobs/${jobId}`)).then((value) => { setInfo(value); setCorrection(value.correction) }).catch(() => {}) }, [jobId])
  if (!job) return <main className="page-wrap narrow-page"><div className="error-box">This job is not saved in this browser.</div></main>
  const corrected = correction?.status === 'completed'
  const labels = info?.labels || []
  const activeLabel = labels.find((cell) => String(cell.label) === selected) || labels[0]
  const activeStyle = activeLabel ? (overrides[activeLabel.label] || { color: MODEL_COLORS[labels.indexOf(activeLabel) % MODEL_COLORS.length], opacity: 1 }) : { color: MODEL_COLORS[0], opacity: 1 }
  function updateActive(field, value) { if (!activeLabel) return; setOverrides((current) => ({ ...current, [activeLabel.label]: { ...(current[activeLabel.label] || activeStyle), [field]: value } })) }
  function exportPublication() { if (!controlsRef.current?.root) return; new GLTFExporter().parse(controlsRef.current.root, (result) => { const content = result instanceof ArrayBuffer ? result : JSON.stringify(result, null, 2); const blob = new Blob([content], { type: result instanceof ArrayBuffer ? 'model/gltf-binary' : 'model/gltf+json' }); downloadBlob(blob, 'publication-model.gltf') }, { binary: false, onlyVisible: true }) }
  return <main className="page-wrap editor-page"><div className="result-heading"><div><p className="kicker">Editor</p><h1>Publication model</h1><div className="result-meta"><span>{info?.sample || 'CWap result'}</span><code>{jobId}</code></div></div><button className="secondary-button" type="button" onClick={() => navigate(`/results/${jobId}/3d`)}>Back to results</button></div><div className="editor-layout"><section className="panel publication-view"><div className="viewer-toolbar"><div><span className="eyebrow">Publication view</span><h2>{corrected ? 'Corrected cell model' : 'Cell model'}</h2></div><button className="secondary-button" type="button" onClick={exportPublication}>Download publication glTF</button></div><ThreeViewer modelUrl={editorUrl(`/jobs/${jobId}/${corrected ? 'corrected-model' : 'model'}`)} colorOverrides={overrides} opacity={globalOpacity} controlsRef={controlsRef} /></section><section className="panel editor-controls"><div className="panel-heading"><div><span className="eyebrow">Appearance</span><h2>Style cells</h2></div></div><p className="panel-copy">Adjust colors and opacity for the displayed model, then download a self-contained glTF for layout and publication work.</p><label className="field-label">Cell</label><select className="wide-select" value={selected || labels[0]?.label || ''} onChange={(event) => setSelected(event.target.value)}>{labels.map((cell) => <option key={cell.label} value={cell.label}>{cell.name} · label {cell.label}</option>)}</select><div className="control-block"><label>Cell color <input type="color" value={activeStyle.color} onChange={(event) => updateActive('color', event.target.value)} /></label><label>Cell opacity <output>{Math.round(Number(activeStyle.opacity) * 100)}%</output><input type="range" min="0.05" max="1" step="0.05" value={activeStyle.opacity} onChange={(event) => updateActive('opacity', Number(event.target.value))} /></label><label>Whole model opacity <output>{Math.round(globalOpacity * 100)}%</output><input type="range" min="0.1" max="1" step="0.05" value={globalOpacity} onChange={(event) => setGlobalOpacity(Number(event.target.value))} /></label></div><button className="secondary-button full-button" type="button" onClick={() => setOverrides({})}>Reset styling</button><div className="editor-note"><strong>Corrected input</strong><span>{corrected ? 'This editor is using segCell.Cor.nii.gz.' : 'Save a correction in the 3D result view to create segCell.Cor.nii.gz.'}</span></div></section></div></main>
}

function App() {
  const path = useLocation()
  const route = parseRoute(path)
  let page = <HomePage />
  if (route.type === 'introduction') page = <IntroductionPage />
  if (route.type === 'jobs') page = <JobsPage />
  if (route.type === 'help') page = <HelpPage />
  if (route.type === 'results') page = <ResultsPage jobId={route.jobId} tab={route.tab} />
  if (route.type === 'editor') page = <EditorPage jobId={route.jobId} />
  return <><Header route={route} />{page}</>
}

createRoot(document.getElementById('root')).render(<App />)
