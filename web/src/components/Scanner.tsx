import { useEffect, useRef, useState } from 'react'
import { BrowserMultiFormatReader, type IScannerControls } from '@zxing/browser'
import { BarcodeFormat, DecodeHintType } from '@zxing/library'
import { Icon } from './Icon'

const hints = new Map<DecodeHintType, unknown>([
  [DecodeHintType.POSSIBLE_FORMATS, [
    BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.CODE_128, BarcodeFormat.CODE_39, BarcodeFormat.QR_CODE,
  ]],
])

/** 同一个码离开镜头超过这么久，再出现才算重新扫描 */
const REPEAT_GAP_MS = 1500

/**
 * 摄像头扫码。continuous=true 时持续识别（收银、借还连续扫书）：
 * 一个码只触发一次，一直停在镜头前不会重复触发；移开 1.5 秒后再对准才算再扫一次。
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
  const [recognized, setRecognized] = useState<string | null>(null)

  useEffect(() => {
    let controls: IScannerControls | null = null
    let stopped = false
    let last = { code: '', seenAt: 0 }
    let flashTimer: ReturnType<typeof setTimeout> | undefined
    const reader = new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 150 })
    reader
      .decodeFromConstraints(
        { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } } },
        videoRef.current!,
        (result, _err, ctl) => {
          if (!result || stopped) return
          const code = result.getText().trim()
          const now = Date.now()
          // 还在镜头里的同一个码：只刷新“最后看到”的时间，不重复触发
          if (code === last.code && now - last.seenAt < REPEAT_GAP_MS) {
            last.seenAt = now
            return
          }
          last = { code, seenAt: now }
          if (navigator.vibrate) navigator.vibrate(60)
          setRecognized(code)
          clearTimeout(flashTimer)
          flashTimer = setTimeout(() => setRecognized(null), 1500)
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
      clearTimeout(flashTimer)
      controls?.stop()
    }
  }, [continuous])

  return (
    <div className="camera">
      <video ref={videoRef} muted playsInline />
      <div className="frame" />
      <div className="cam-hint">{error ?? (recognized ? `已识别 ${recognized}，可以移开` : hint)}</div>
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
