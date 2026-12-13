import { useEffect, useRef, useState } from 'react'
import { BrowserMultiFormatReader, type IScannerControls } from '@zxing/browser'
import { BarcodeFormat, DecodeHintType } from '@zxing/library'
import { Icon } from './Icon'

const hints = new Map<DecodeHintType, unknown>([
  [DecodeHintType.POSSIBLE_FORMATS, [
    BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.CODE_128, BarcodeFormat.CODE_39, BarcodeFormat.QR_CODE,
  ]],
])

/**
 * 摄像头扫码。continuous=true 时持续识别（收银连续扫书），同一个码 2 秒内只触发一次。
 */
export function CameraScanner({ onCode, continuous = false, hint = '对准书背条码或会员卡' }: {
  onCode: (code: string) => void
  continuous?: boolean
  hint?: string
}) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const onCodeRef = useRef(onCode)
  onCodeRef.current = onCode
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let controls: IScannerControls | null = null
    let stopped = false
    let last = { code: '', at: 0 }
    const reader = new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 150 })
    reader
      .decodeFromConstraints(
        { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } } },
        videoRef.current!,
        (result, _err, ctl) => {
          if (!result || stopped) return
          const code = result.getText().trim()
          const now = Date.now()
          if (code === last.code && now - last.at < 2000) return
          last = { code, at: now }
          if (navigator.vibrate) navigator.vibrate(60)
          onCodeRef.current(code)
          if (!continuous) {
            stopped = true
            ctl.stop()
          }
        },
      )
      .then((c) => {
        controls = c
        if (stopped) c.stop()
      })
      .catch((e: Error) => {
        setError(
          /Permission|NotAllowed/i.test(e.name + e.message)
            ? '没有摄像头权限，请在浏览器设置中允许使用摄像头'
            : /secure|https/i.test(e.message)
              ? '摄像头需要 HTTPS 访问'
              : '无法打开摄像头：' + e.message,
        )
      })
    return () => {
      stopped = true
      controls?.stop()
    }
  }, [continuous])

  return (
    <div className="camera">
      <video ref={videoRef} muted playsInline />
      <div className="frame" />
      <div className="cam-hint">{error ?? hint}</div>
    </div>
  )
}

/**
 * 扫码输入框：支持 USB/蓝牙扫码枪（键盘输入 + 回车）与手动输入，旁边的按钮打开摄像头。
 */
export function ScanInput({ onCode, placeholder = '扫码或输入 ISBN / 卡号 / 手机号', autoFocus = false, cameraContinuous = false, showCameraInitially = false }: {
  onCode: (code: string) => void
  placeholder?: string
  autoFocus?: boolean
  cameraContinuous?: boolean
  showCameraInitially?: boolean
}) {
  const [value, setValue] = useState('')
  const [camera, setCamera] = useState(showCameraInitially)
  const inputRef = useRef<HTMLInputElement>(null)

  const submit = () => {
    const code = value.trim()
    if (!code) return
    setValue('')
    onCode(code)
  }

  return (
    <div className="stack" style={{ gap: 10 }}>
      {camera && (
        <CameraScanner
          continuous={cameraContinuous}
          onCode={(c) => {
            if (!cameraContinuous) setCamera(false)
            onCode(c)
          }}
        />
      )}
      <form className="scan-input" onSubmit={(e) => { e.preventDefault(); submit() }}>
        <input
          ref={inputRef}
          className="input"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={placeholder}
          aria-label={placeholder}
          autoFocus={autoFocus}
          autoComplete="off"
          enterKeyHint="search"
        />
        <button type="button" className={`btn ${camera ? 'outline' : 'dark'}`} style={{ height: 52 }}
          onClick={() => setCamera((c) => !c)}>
          <Icon name={camera ? 'close' : 'camera'} />
          <span className="hide-mobile">{camera ? '关闭' : '摄像头'}</span>
        </button>
      </form>
    </div>
  )
}
