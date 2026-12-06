'use client'

import Link from 'next/link'

export default function SkipLink() {
  return (
    <a
      className="fixed left-[-9999px] top-[-9999px] px-4 py-2 bg-blue-600 text-white rounded-md z-[9999] focus:outline-none"
      href="#main"
    >
      Skip to main content
    </a>
  )
}
