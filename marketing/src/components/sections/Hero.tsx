'use client'

import Link from 'next/link'
import { Wifi, Router, ShieldCheck, RefreshCw } from 'lucide-react'
import { BRAND } from '@/lib/brand'

export function Hero() {
  return (
    <section className="relative bg-white overflow-hidden py-16 lg:py-24 pb-0">
      <div className="relative max-w-7xl mx-auto px-6 sm:px-8 lg:px-12 overflow-hidden">
        {/* Decorative grid pattern */}
        <div className="absolute inset-0 -z-10 bg-[url('data:image/svg+xml,%3Csvg width=%2260%22 height=%2260%22 viewBox=%220 0 60 60%22 xmlns=%22http://www.w3.org/2000/svg%22%3E%3Cg fill=%22%23e2e8f0%22 fill-opacity=%220.4%22 fill-rule=%22evenodd%22%3E%3Ccircle cx=%2230%22 cy=%2230%22 r=%222%22/%3E%3C/g%3E%3C/svg%3E')"] opacity-50"></div>

        <div className="max-w-2xl md:max-w-3xl lg:max-w-none z-10 text-center lg:text-left lg:ml-[10%]">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-md bg-blue-50 text-blue-600 text-sm font-semibold mb-6">
            <Wifi className="h-4 w-4" />
            Open beta — free tier available
          </div>
          <h1 className="text-4xl md:text-6xl font-bold text-gray-900 leading-tight mb-6 lg:text-6xl">
            <span className="text-blue-600">Paste one script.</span> Run your network.
          </h1>
          <p className="text-lg text-gray-600 mb-8 max-w-lg leading-relaxed">
            RADIUS auth, prepaid vouchers, captive portal, and remote router management for MikroTik routers. Run your ISP billing on one server.
          </p>
          <div className="flex flex-col sm:flex-row gap-3 justify-center lg:justify-start">
            <Link href="/signup" className="flex items-center justify-center px-6 py-3 bg-blue-600 text-white font-medium rounded-lg hover:bg-blue-700 transition-colors">
              Start free trial
            </a>
            <a href="/how-it-works" className="flex items-center justify-center px-6 py-3 bg-white text-gray-900 border border-gray-200 rounded-lg font-medium hover:bg-gray-50 transition-colors">
              See how it works
            </a>
          </div>
        </div>
        <div className="relative mt-12 md:mt-0 md:absolute md:right-1/4 md:w-[400px]">
          <TerminalCard />
        </div>
      </div>
    </section>
  )
}

function TerminalCard() {
  return (
    <div className="relative overflow-hidden rounded-xl border border-gray-200 bg-gray-900 shadow-2xl w-full max-w-lg shadow-2xl">
      <div className="flex items-center gap-2 px-4 py-2 bg-gray-700/50 rounded-t-lg">
        <div className="flex gap-1.5">
          <div className="w-3 h-3 rounded-full bg-red-500" />
          <div className="w-3 h-3 rounded-full bg-yellow-500" />
          <div className="w-3 h-3 rounded-full bg-green-500" />
        </div>
        <span className="text-xs font-mono text-gray-400">mikrotik-billing@router:/home/admin#</span>
        <div className="flex-1"></div>
        <div className="flex items-center gap-1 px-2 py-1 rounded-md bg-gray-700 text-xs text-white font-mono">
          <span className="text-green-400">●</span>
          Connected
        </div>
      </div>
      <div className="p-4 font-mono text-sm bg-black/50 overflow-x-auto whitespace-pre">
        {`<# MikroTik Billing Setup Script
# Paste this into WinBox > New Terminal
# Generates RADIUS client, hotspot profile, CoA incoming

/radius incoming set accept=yes port=3799

/radius add service=hotspot,ppp address=192.168.88.1 secret=\${SECRET} \\
  authentication-port=1812 accounting-port=1813

/ip hotspot profile set [find default=yes] use-radius=yes radius-accounting=yes

/ppp aaa set use-radius=yes radius-accounting=yes

/ip firewall filter add chain=input protocol=udp src-address=192.168.88.1 dst-port=1812,1813,3799 action=accept comment="RADIUS"

/ip hotspot walled-garden ip add action=accept dst-address=192.168.88.1 comment="billing-server"

/system scheduler add name=billing-health start-time=00:00:00 interval=1m on-event="/system script run billing-health"

:put "Installation complete. Reboot router to apply firewall rules."`}

      </div>
    </div>
  )
}
