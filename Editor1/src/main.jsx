import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import './styles.css'

const initialJobId = new URLSearchParams(window.location.search).get('jobid') || ''

function Icon({ name, size = 18 }) {
  const common = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }
  const paths = {
    orbit: <><circle cx="12" cy="12" r="2.2"/><ellipse cx="12" cy="12" rx="9" ry="4.5" transform="rotate(-35 12 12)"/><circle cx="19.1" cy="5.6" r="1.2" fill="currentColor" stroke="none"/></>,
    search: <><circle cx="10.8" cy="10.8" r="6.3"/><path d="m16 16 4.5 4.5"/></>,
    reset: <><path d="M4 12a8 8 0 1 0 2.3-5.6L4 8.7"/><path d="M4 4v4.7h4.7"/></>,
    download: <><path d="M12 3v12m0 0 4-4m-4 4-4-4"/><path d="M4 17v3h16v-3"/></>,
    chevron: <path d="m9 18 6-6-6-6"/>,
    check: <path d="m5 12 4 4L19 6"/>,
    grid: <><rect x="3.5" y="3.5" width="7" height="7" rx="1"/><rect x="13.5" y="3.5" width="7" height="7" rx="1"/><rect x="3.5" y="13.5" width="7" height="7" rx="1"/><rect x="13.5" y="13.5" width="7" height="7" rx="1"/></>,
  }
  return <svg {...common}>{paths[name]}</svg>
}

function formatCount(value) {
  return new Intl.NumberFormat('en-US').format(value)
}

function ModelViewer({ jobId, corrected, removedLabels }) {
  const mountRef = useRef(null)
  const viewRef = useRef(null)
  const [modelState, setModelState] = useState('loading')
  const [hoveredLabel, setHoveredLabel] = useState(null)

  useEffect(() => {
    if (!mountRef.current) return undefined
    const host = mountRef.current
    const scene = new THREE.Scene()
    scene.background = new THREE.Color('#edf0ed')
    const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 1400)
    camera.position.set(175, -245, 205)

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.2
    renderer.setSize(host.clientWidth, host.clientHeight)
    host.replaceChildren(renderer.domElement)

    scene.add(new THREE.HemisphereLight('#ffffff', '#a5adb0', 2.1))
    const keyLight = new THREE.DirectionalLight('#ffffff', 2.4)
    keyLight.position.set(110, -80, 170)
    scene.add(keyLight)
    const fillLight = new THREE.DirectionalLight('#c4e2de', 1.2)
    fillLight.position.set(-140, 60, 20)
    scene.add(fillLight)

    const floor = new THREE.GridHelper(360, 18, '#c5cdca', '#d9dfdc')
    floor.material.transparent = true
    floor.material.opacity = 0.46
    scene.add(floor)

    let active = true
    let frame = 0
    let root = null
    const controller = new AbortController()
    const cellMeshes = []
    const fadedMaterials = new Map()
    const fadedMaterial = (original) => {
      if (!fadedMaterials.has(original)) {
        const faded = original.clone()
        faded.transparent = true
        faded.opacity = original.opacity * 0.25
        faded.depthWrite = false
        fadedMaterials.set(original, faded)
      }
      return fadedMaterials.get(original)
    }
    const render = () => {
      if (!active) return
      frame = window.requestAnimationFrame(render)
      renderer.render(scene, camera)
    }
    const resize = () => {
      if (!host.clientWidth || !host.clientHeight) return
      camera.aspect = host.clientWidth / host.clientHeight
      camera.updateProjectionMatrix()
      renderer.setSize(host.clientWidth, host.clientHeight)
    }
    resize()

    setModelState('loading')
    setHoveredLabel(null)
    const modelUrl = new URL(`/api/jobs/${encodeURIComponent(jobId)}/${corrected ? 'corrected-model' : 'model'}`, window.location.origin)
    fetch(modelUrl, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error('Could not load the glTF model.')
        return response.text()
      })
      .then((source) => active && new GLTFLoader().parseAsync(source, new URL('.', modelUrl).href))
      .then((gltf) => {
        if (!active) return
        root = gltf.scene
        root.traverse((mesh) => {
          if (!mesh.isMesh) return
          const original = mesh.material
          const materials = Array.isArray(original) ? original : [original]
          for (const material of materials) material.side = THREE.DoubleSide
          let node = mesh
          while (node && node.userData.segmentationLabel == null) node = node.parent
          if (!node) return
          const label = Number(node.userData.segmentationLabel)
          mesh.userData.segmentationLabel = label
          // nii2gltf supplies vertex colors without a material. Use diffuse lighting
          // for these cell surfaces instead of the loader's metallic fallback.
          if (!gltf.parser.json.materials?.length && original.isMeshStandardMaterial && original.vertexColors) {
            original.metalness = 0
          }
          const faded = Array.isArray(original) ? original.map(fadedMaterial) : fadedMaterial(original)
          cellMeshes.push({ mesh, label, original, faded })
        })
        root.rotation.x = Math.PI / 2
        scene.add(root)
        const box = new THREE.Box3().setFromObject(root)
        const center = box.getCenter(new THREE.Vector3())
        root.position.sub(center)
        const centeredBox = new THREE.Box3().setFromObject(root)
        const boundsSphere = centeredBox.getBoundingSphere(new THREE.Sphere())
        const radius = Math.max(boundsSphere.radius, 1e-6)
        floor.position.y = centeredBox.max.y + radius * 0.1
        resize()
        const verticalFov = THREE.MathUtils.degToRad(camera.fov)
        const horizontalFov = 2 * Math.atan(Math.tan(verticalFov / 2) * camera.aspect)
        const direction = new THREE.Vector3(0.72, -1, 0.72).normalize()
        const right = new THREE.Vector3().crossVectors(direction, camera.up).normalize()
        const viewUp = new THREE.Vector3().crossVectors(right, direction).normalize()
        const horizontalLimit = Math.tan(horizontalFov / 2)
        const verticalLimit = Math.tan(verticalFov / 2)
        let distance = 0
        for (const x of [centeredBox.min.x, centeredBox.max.x]) {
          for (const y of [centeredBox.min.y, centeredBox.max.y]) {
            for (const z of [centeredBox.min.z, centeredBox.max.z]) {
              const corner = new THREE.Vector3(x, y, z)
              const depth = corner.dot(direction)
              distance = Math.max(
                distance,
                depth + Math.abs(corner.dot(right)) / horizontalLimit,
                depth + Math.abs(corner.dot(viewUp)) / verticalLimit,
              )
            }
          }
        }
        distance = Math.max(distance, radius) * 1.18
        camera.position.copy(direction.multiplyScalar(distance))
        camera.lookAt(0, 0, 0)
        camera.near = Math.max(distance / 1000, 1e-8)
        camera.far = distance * 10
        camera.updateProjectionMatrix()
        const homeRotation = root.rotation.clone()
        viewRef.current = {
          cellMeshes,
          camera,
          root,
          home: camera.position.clone(),
          homeRotation,
        }
        setModelState('ready')
        render()
      })
      .catch((error) => {
        if (active) setModelState(error.message || 'The glTF model could not be displayed.')
      })

    const raycaster = new THREE.Raycaster()
    const pointer = new THREE.Vector2()
    const pick = (event) => {
      if (!root || !host.clientWidth || !host.clientHeight) return
      const bounds = renderer.domElement.getBoundingClientRect()
      pointer.x = ((event.clientX - bounds.left) / bounds.width) * 2 - 1
      pointer.y = -((event.clientY - bounds.top) / bounds.height) * 2 + 1
      raycaster.setFromCamera(pointer, camera)
      const hit = raycaster.intersectObject(root, true).find((item) => item.object.userData.segmentationLabel)
      setHoveredLabel(hit?.object.userData.segmentationLabel ?? null)
    }
    renderer.domElement.addEventListener('pointermove', pick)

    let pointerDown = null
    const startDrag = (event) => { pointerDown = { x: event.clientX, y: event.clientY } }
    const drag = (event) => {
      if (!pointerDown || !root) return
      const dx = event.clientX - pointerDown.x
      const dy = event.clientY - pointerDown.y
      pointerDown = { x: event.clientX, y: event.clientY }
      root.rotation.z += dx * 0.008
      root.rotation.x += dy * 0.008
    }
    const stopDrag = () => { pointerDown = null }
    renderer.domElement.addEventListener('pointerdown', startDrag)
    window.addEventListener('pointermove', drag)
    window.addEventListener('pointerup', stopDrag)
    const zoom = (event) => {
      event.preventDefault()
      const homeDistance = viewRef.current?.home.length()
      if (!homeDistance) return
      const distance = camera.position.length() * (event.deltaY > 0 ? 1.08 : 0.92)
      if (distance < homeDistance * 0.12 || distance > homeDistance * 7) return
      camera.position.setLength(distance)
    }
    renderer.domElement.addEventListener('wheel', zoom, { passive: false })
    const resizeObserver = new ResizeObserver(resize)
    resizeObserver.observe(host)

    return () => {
      active = false
      controller.abort()
      window.cancelAnimationFrame(frame)
      resizeObserver.disconnect()
      renderer.domElement.removeEventListener('pointermove', pick)
      renderer.domElement.removeEventListener('pointerdown', startDrag)
      renderer.domElement.removeEventListener('wheel', zoom)
      window.removeEventListener('pointermove', drag)
      window.removeEventListener('pointerup', stopDrag)
      cellMeshes.forEach(({ mesh, original }) => { mesh.material = original })
      fadedMaterials.forEach((material) => material.dispose())
      if (root) {
        root.traverse((object) => {
          object.geometry?.dispose()
          const materials = Array.isArray(object.material) ? object.material : [object.material]
          materials.filter(Boolean).forEach((material) => material.dispose())
        })
      }
      floor.geometry.dispose()
      floor.material.dispose()
      renderer.dispose()
      renderer.domElement.remove()
      viewRef.current = null
    }
  }, [jobId, corrected])

  useEffect(() => {
    const current = viewRef.current
    if (!current) return
    current.cellMeshes.forEach(({ mesh, label, original, faded }) => {
      mesh.material = !corrected && removedLabels.has(label) ? faded : original
    })
  }, [removedLabels, corrected, modelState])

  const resetView = useCallback(() => {
    const current = viewRef.current
    if (!current) return
    current.camera.position.copy(current.home)
    current.camera.lookAt(0, 0, 0)
    current.root.rotation.copy(current.homeRotation)
  }, [])

  return <div className="viewer-wrap">
    <div ref={mountRef} className="model-canvas" aria-label="Interactive 3D cell model" />
    {modelState !== 'ready' && <div className="viewer-message">
      {modelState === 'loading' ? <><span className="loading-ring" /> Loading cell meshes</> : <>{modelState}</>}
    </div>}
    <div className="viewer-topline">
      <div className="view-mode"><span className={`status-dot ${corrected ? 'is-corrected' : ''}`} />{corrected ? 'Corrected model' : 'Original model'}</div>
      <button className="icon-button reset-view-button" type="button" onClick={resetView} disabled={modelState !== 'ready'} title="Reset view" aria-label="Reset model view"><Icon name="reset" size={16} /><span>Reset view</span></button>
    </div>
    <div className="viewer-axis"><span>X</span><i /><span>Y</span><i /><span>Z</span></div>
    {hoveredLabel !== null && <div className="hover-card"><span>Label {hoveredLabel}</span><b>Mesh selected</b></div>}
  </div>
}

function App() {
  const [jobInput, setJobInput] = useState(initialJobId)
  const [activeJob, setActiveJob] = useState(null)
  const [filter, setFilter] = useState('')
  const [removeLabels, setRemoveLabels] = useState(new Set())
  const [corrected, setCorrected] = useState(false)
  const [operation, setOperation] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [showJobInput, setShowJobInput] = useState(!initialJobId)
  const jobRequest = useRef(null)

  const openJob = useCallback(async (jobId) => {
    if (!jobId) return
    jobRequest.current?.abort()
    const controller = new AbortController()
    jobRequest.current = controller
    setBusy(true)
    setError('')
    setNotice('')
    setActiveJob(null)
    setOperation(null)
    setCorrected(false)
    try {
      const response = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, { signal: controller.signal })
      const data = await response.json()
      if (!response.ok) throw new Error(data.detail || 'Job could not be loaded.')
      setActiveJob(data)
      setFilter('')
      setRemoveLabels(new Set())
      setOperation(data.correction || null)
      if (data.correction?.status === 'completed') {
        setRemoveLabels(new Set(data.correction.removeLabels || []))
        setCorrected(true)
      }
      window.history.replaceState({}, '', `${window.location.pathname}?jobid=${encodeURIComponent(jobId)}`)
      setShowJobInput(false)
    } catch (loadError) {
      if (!controller.signal.aborted) {
        setError(loadError.message)
        setShowJobInput(true)
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }, [])

  useEffect(() => {
    if (initialJobId) openJob(initialJobId.trim())
    return () => jobRequest.current?.abort()
  }, [openJob])

  useEffect(() => {
    if (!activeJob || operation?.status !== 'running') return undefined
    let cancelled = false
    const poll = async () => {
      try {
        const response = await fetch(`/api/jobs/${encodeURIComponent(activeJob.jobId)}/correction`)
        const data = await response.json()
        if (!response.ok) throw new Error(data.detail || 'Could not check correction progress.')
        if (cancelled) return
        setOperation(data)
        if (data.status === 'completed') {
          setCorrected(true)
          setNotice('Corrected segmentation and glTF are ready in this job’s output folder.')
          setActiveJob((current) => current ? { ...current, cellCount: data.remainingCellCount } : current)
        }
        if (data.status === 'failed') setError(data.error || 'niiFilter could not complete the correction.')
      } catch (pollError) {
        if (!cancelled) setError(pollError.message)
      }
    }
    poll()
    const timer = window.setInterval(poll, 1400)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [activeJob?.jobId, operation?.status])

  const rows = activeJob?.labels || []
  const visibleRows = useMemo(() => {
    const query = filter.trim().toLowerCase()
    if (!query) return rows
    return rows.filter((row) => row.name.toLowerCase().includes(query) || String(row.label).includes(query))
  }, [filter, rows])
  const checkedCount = rows.length - removeLabels.size

  const setKept = (label, keep) => {
    setRemoveLabels((current) => {
      const next = new Set(current)
      if (keep) next.delete(label)
      else next.add(label)
      return next
    })
    setCorrected(false)
    setNotice('')
  }

  const setAllVisible = (keep) => {
    setRemoveLabels((current) => {
      const next = new Set(current)
      visibleRows.forEach((row) => keep ? next.delete(row.label) : next.add(row.label))
      return next
    })
    setCorrected(false)
    setNotice('')
  }

  const runCorrection = async () => {
    if (!activeJob || !removeLabels.size || operation?.status === 'running') return
    setError('')
    setNotice('')
    try {
      const response = await fetch(`/api/jobs/${encodeURIComponent(activeJob.jobId)}/correction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ remove_labels: [...removeLabels] }),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.detail || 'Could not start the correction.')
      setOperation(data)
      setCorrected(false)
    } catch (runError) {
      setError(runError.message)
    }
  }

  const allChecked = visibleRows.length > 0 && visibleRows.every((row) => !removeLabels.has(row.label))
  const noneChecked = visibleRows.length > 0 && visibleRows.every((row) => removeLabels.has(row.label))
  const correctionRunning = operation?.status === 'running'

  return <main className="app-shell">
    <header className="topbar">
      <a className="brand" href="/" aria-label="CWap Editor home">
        <span className="brand-mark"><span /><span /><span /><span /></span>
        <span>CWAP <b>STUDIO</b></span>
      </a>
      <div className="topbar-right">
        <span className="tool-label">SEGMENTATION EDITOR</span>
        <span className="topbar-separator" />
        <button className="quiet-button" type="button" onClick={() => { setShowJobInput((show) => !show); setError('') }}>
          {activeJob ? 'Switch job' : 'Open a job'} <Icon name="chevron" size={15} />
        </button>
      </div>
    </header>

    {showJobInput && <form className="job-picker" onSubmit={(event) => { event.preventDefault(); openJob(jobInput.trim()) }}>
      <div className="job-picker-copy"><span className="eyebrow">OPEN EXISTING SEGMENTATION</span><h1>Choose a job to edit.</h1><p>Paste a job ID to inspect its cell meshes and prepare a corrected segmentation.</p></div>
      <label className="job-input-wrap"><span>JOB ID</span><input value={jobInput} onChange={(event) => setJobInput(event.target.value)} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" autoComplete="off" spellCheck="false" /></label>
      <button className="primary-button open-button" type="submit" disabled={busy || !jobInput.trim()}>{busy ? 'Opening…' : 'Open job'} <Icon name="chevron" size={16} /></button>
    </form>}

    <section className="workspace">
      <div className="workspace-heading">
        <div>
          <div className="breadcrumbs"><span>Workspace</span><Icon name="chevron" size={12} /><b>Cell segmentation</b></div>
          <h1>{activeJob?.sample || 'Review cell segmentation'}{activeJob?.timepoint != null && <span className="heading-timepoint">TP {String(activeJob.timepoint).padStart(3, '0')}</span>}</h1>
          <div className="job-meta">
            {activeJob ? <><span className="method-pill">{activeJob.method}</span><span className="meta-divider" /><code>{activeJob.jobId}</code><button className="copy-job" type="button" aria-label="Copy job ID" onClick={() => navigator.clipboard.writeText(activeJob.jobId).then(() => setNotice('Job ID copied.'))}>Copy</button></> : <span>Load a completed job to preview its 3D output</span>}
          </div>
        </div>
        {activeJob && <div className="summary-stats">
          <div><span>SEGMENTED CELLS</span><strong>{formatCount(rows.length)}</strong></div>
          <i />
          <div><span>MARKED FOR REMOVAL</span><strong className={removeLabels.size ? 'warn-count' : ''}>{formatCount(removeLabels.size)}</strong></div>
        </div>}
      </div>

      {error && <div className="alert error-alert" role="alert"><span>{error}</span><button type="button" onClick={() => setError('')} aria-label="Dismiss error">×</button></div>}
      {notice && <div className="alert success-alert" role="status"><span>{notice}</span><button type="button" onClick={() => setNotice('')} aria-label="Dismiss notice">×</button></div>}

      <div className="editor-grid">
        <section className="model-panel panel">
          <div className="panel-heading model-heading">
            <div><span className="section-kicker">3D REVIEW</span><h2>Cell model</h2></div>
            {activeJob && <div className="model-heading-right"><span className="mesh-count"><i />{formatCount(corrected && operation?.remainingCellCount != null ? operation.remainingCellCount : rows.length)} meshes</span><button className="icon-button export-button" type="button" onClick={() => window.open(`/api/jobs/${encodeURIComponent(activeJob.jobId)}/${corrected ? 'corrected-model-download' : 'model-download'}`, '_blank')} aria-label="Download glTF model"><Icon name="download" size={17} /></button></div>}
          </div>
          <div className="model-area">
            {activeJob ? <ModelViewer jobId={activeJob.jobId} corrected={corrected} removedLabels={removeLabels} /> : <div className="empty-view"><div className="empty-orbit"><span /><span /><span /><span /></div><p>Open a job to view the 3D model</p><small>glTF preview loads from the job output</small></div>}
          </div>
          <div className="viewer-footer">
            <span><i className="drag-hint" />Drag to rotate <b>·</b> Scroll to zoom</span>
            {operation?.status === 'completed' && <div className="model-toggle"><button type="button" className={!corrected ? 'active' : ''} onClick={() => setCorrected(false)}>Original</button><button type="button" className={corrected ? 'active' : ''} onClick={() => setCorrected(true)}>Corrected</button></div>}
            {operation?.status === 'running' && <span className="processing-tag"><span className="loading-ring small-ring" />{operation.stageLabel || 'Processing correction'}</span>}
          </div>
        </section>

        <section className="labels-panel panel">
          <div className="panel-heading labels-heading">
            <div><span className="section-kicker">CELL INVENTORY</span><h2>Labels <span className="label-total">{activeJob ? formatCount(rows.length) : '—'}</span></h2></div>
            {activeJob && <span className="keep-key"><i />Keep</span>}
          </div>
          <div className="table-controls">
            <label className="search-field"><Icon name="search" size={16} /><input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Find a cell or label" aria-label="Find a cell or label" disabled={!activeJob} /><kbd>⌘ K</kbd></label>
            <div className="bulk-actions"><button disabled={!activeJob || correctionRunning || allChecked} onClick={() => setAllVisible(true)} type="button">Keep all</button><span /> <button disabled={!activeJob || correctionRunning || noneChecked} onClick={() => setAllVisible(false)} type="button">Clear all</button></div>
          </div>
          <div className="table-scroll">
            <table>
              <thead><tr><th className="keep-column"><span className="sr-only">Keep cell</span></th><th>CELL NAME</th><th>LABEL</th><th>VOXELS</th><th><span className="sr-only">Selection state</span></th></tr></thead>
              <tbody>
                {!activeJob && <tr className="empty-row"><td colSpan="5"><span className="empty-table-mark"><Icon name="grid" size={19} /></span>Cells will appear here</td></tr>}
                {activeJob && visibleRows.length === 0 && <tr className="empty-row"><td colSpan="5">No labels match “{filter}”</td></tr>}
                {visibleRows.map((row) => {
                  const keep = !removeLabels.has(row.label)
                  return <tr className={!keep ? 'row-remove' : ''} key={row.label}>
                    <td className="keep-column"><label className="checkbox-wrap"><input aria-label={`Keep ${row.name}`} type="checkbox" checked={keep} disabled={correctionRunning} onChange={(event) => setKept(row.label, event.target.checked)} /><span className="custom-checkbox"><Icon name="check" size={12} /></span></label></td>
                    <td><span className="cell-name">{row.name}</span></td>
                    <td><span className="label-number">{String(row.label).padStart(3, '0')}</span></td>
                    <td className="voxel-count">{formatCount(row.voxelCount)}</td>
                    <td><span className={`row-state ${keep ? '' : 'remove-state'}`}>{keep ? 'Keep' : 'Remove'}</span></td>
                  </tr>
                })}
              </tbody>
            </table>
          </div>
          <div className="table-footer"><span>Showing <b>{formatCount(visibleRows.length)}</b> of <b>{formatCount(rows.length)}</b> cells</span><span>Labels come from segmentation voxels</span></div>
        </section>
      </div>

      <section className={`action-bar ${removeLabels.size ? 'has-removals' : ''}`}>
        <div className="action-copy"><span className="action-icon"><Icon name="orbit" size={18} /></span><div><b>{removeLabels.size ? `${formatCount(removeLabels.size)} ${removeLabels.size === 1 ? 'cell' : 'cells'} marked for removal` : 'Segmentation ready'}</b><span>{removeLabels.size ? `${formatCount(checkedCount)} cells will remain in the corrected model` : 'Uncheck cells in the table to preview removal'}</span></div></div>
        <div className="action-controls">
          {operation?.status === 'completed' && <a className="download-link" href={`/api/jobs/${encodeURIComponent(activeJob.jobId)}/corrected-nifti`} download><Icon name="download" size={16} /> Download corrected NIfTI</a>}
          <button className="primary-button run-button" type="button" disabled={!activeJob || !removeLabels.size || correctionRunning} onClick={runCorrection}>
            {correctionRunning ? <><span className="loading-ring button-ring" />Filtering labels</> : operation?.status === 'completed' ? 'Run correction again' : 'Generate corrected model'}
            {!correctionRunning && <Icon name="chevron" size={16} />}
          </button>
        </div>
      </section>
      {correctionRunning && <div className="progress-track"><span style={{ width: `${Math.max(6, operation.percent || 5)}%` }} /></div>}
      {operation?.status === 'completed' && <div className="output-paths"><span><Icon name="check" size={15} /> Saved to <code>Data/{activeJob.jobId}/output/</code></span><span><a href={`/api/jobs/${encodeURIComponent(activeJob.jobId)}/corrected-model-download`} download>Download corrected glTF <Icon name="download" size={14} /></a></span></div>}
      <footer className="page-footer"><span>CWap segmentation workspace</span><span>niiFilter <b>·</b> nii2gltf</span></footer>
    </section>
  </main>
}

createRoot(document.getElementById('root')).render(<React.StrictMode><App /></React.StrictMode>)
