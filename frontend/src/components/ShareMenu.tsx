import {
  RiArrowDownSLine, RiCheckLine, RiDownloadLine, RiLinksLine, RiMailSendLine, RiPrinterLine, RiShareForwardLine, RiSmartphoneLine,
  type RemixiconComponentType,
} from '@remixicon/react'
import { useState } from 'react'
import * as Dropdown from '../alignui/dropdown'
import { downloadFile, fetchFile, openFile } from '../api/client'
import { Button } from './ui'

export type ShareExtra = { label: string; icon: RemixiconComponentType; onSelect: () => void; hint?: string; disabled?: boolean }

/** One Share button for every document in the program: print, save as PDF, send on, email, copy the link.
 *  Give `pdf` (the API path of the document's PDF) or `onPrint` (print this screen); the rest is optional. */
export function ShareMenu({ pdf, fileName, onPrint, email, extra, onError, label = 'Share', disabled }: {
  pdf?: string
  fileName?: string
  onPrint?: () => void
  email?: { onSend: () => void; to?: string; pending?: boolean; disabled?: boolean }
  extra?: ShareExtra[]
  onError?: (e: unknown) => void
  label?: string
  disabled?: boolean
}) {
  const [copied, setCopied] = useState(false)
  const fail = (e: unknown) => onError?.(e)
  const name = `${(fileName || 'document').replace(/[\\/:*?"<>|]+/g, '-')}.pdf`
  // The phone/Mac share sheet (WhatsApp, Messages, AirDrop…) where the browser offers one for files.
  const canSendOn = typeof navigator !== 'undefined' && typeof navigator.canShare === 'function'
    && navigator.canShare({ files: [new File([''], 'x.pdf', { type: 'application/pdf' })] })
  const sendOn = async () => {
    if (!pdf) return
    try {
      const file = new File([await fetchFile(pdf)], name, { type: 'application/pdf' })
      await navigator.share({ files: [file], title: fileName })
    } catch (e) {
      if ((e as Error)?.name !== 'AbortError') fail(e)
    }
  }
  const items: (ShareExtra & { key: string })[] = [
    ...(pdf || onPrint ? [{ key: 'print', label: 'Print', icon: RiPrinterLine, onSelect: () => (onPrint ? onPrint() : void openFile(pdf!).catch(fail)) }] : []),
    ...(pdf ? [{ key: 'pdf', label: 'Download PDF', icon: RiDownloadLine, onSelect: () => void downloadFile(pdf, name).catch(fail) }] : []),
    ...(pdf && canSendOn ? [{ key: 'send', label: 'Send to…', hint: 'WhatsApp, Messages, AirDrop', icon: RiSmartphoneLine, onSelect: () => void sendOn() }] : []),
    ...(email ? [{ key: 'email', label: email.pending ? 'Sending…' : 'Email', hint: email.to ? `to ${email.to}` : 'to the party', icon: RiMailSendLine, onSelect: email.onSend, disabled: email.disabled || email.pending }] : []),
    { key: 'link', label: copied ? 'Link copied' : 'Copy link', hint: 'for someone with ERP access', icon: copied ? RiCheckLine : RiLinksLine,
      onSelect: () => { void navigator.clipboard.writeText(window.location.href); setCopied(true); setTimeout(() => setCopied(false), 1500) } },
    ...(extra ?? []).map((x, i) => ({ ...x, key: `x${i}` })),
  ]
  const firstExtra = items.findIndex((x) => x.key.startsWith('x'))
  return (
    <Dropdown.Root>
      <Dropdown.Trigger asChild>
        <Button icon={RiShareForwardLine} disabled={disabled}>
          <span className="inline-flex items-center gap-1">{label}<RiArrowDownSLine className="size-4 opacity-70" /></span>
        </Button>
      </Dropdown.Trigger>
      <Dropdown.Content align="end" className="w-[260px]">
        {items.map((x, i) => (
          <div key={x.key}>
            {i === firstExtra && <Dropdown.Separator className="my-1 h-px bg-stroke-soft-200" />}
            <Dropdown.Item onSelect={x.onSelect} disabled={x.disabled}>
              <Dropdown.ItemIcon as={x.icon} />
              <span className="flex min-w-0 flex-col">
                <span>{x.label}</span>
                {x.hint && <span className="truncate text-paragraph-xs text-text-sub-600">{x.hint}</span>}
              </span>
            </Dropdown.Item>
          </div>
        ))}
      </Dropdown.Content>
    </Dropdown.Root>
  )
}
