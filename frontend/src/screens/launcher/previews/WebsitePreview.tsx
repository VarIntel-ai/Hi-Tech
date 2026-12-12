/**
 * Website: the client's own website and nothing else, filling the screen. The only extra is a small "All apps" button
 * in a corner to get back. The site's files ship with this app (frontend/public/site, served at /site/) until it is
 * uploaded to hitechenterprises.co.in; then SITE_URL can point there instead.
 */
import { RiArrowLeftLine } from '@remixicon/react'
import { Link } from 'react-router-dom'

const SITE_URL = '/site/'

export function WebsiteFull() {
  return (
    <div className="fixed inset-0 bg-white">
      <iframe src={SITE_URL} title="Hi-Tech Enterprises website" className="block h-full w-full border-0" />
      <Link to="/apps" className="pv-site-back fixed bottom-4 left-4 z-10 inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-label-sm no-underline">
        <RiArrowLeftLine className="size-4" /> All apps
      </Link>
    </div>
  )
}
