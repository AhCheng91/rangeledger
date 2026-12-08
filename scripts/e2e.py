#!/usr/bin/env python3
"""Headless end-to-end verification for the RangeLedger console.

Boots the server if it is not already running, drives a real Chromium through the
desk (preset pairs, range changes, venue switching, custom tokens, Blink build),
fails on any console error, page error, failed request or key leak, and writes the
README screenshots.

    python3 scripts/e2e.py            # boots the app on :8787
    BASE_URL=http://127.0.0.1:8787 python3 scripts/e2e.py
"""

import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHOTS = os.path.join(ROOT, "screenshots")
BASE = os.environ.get("BASE_URL", "http://127.0.0.1:8787")
DEMO_ACCOUNT = "4S9tXLuSmcdMEbLtNxgWokBhcVmaoQQR8zv7svaYh7nP"

os.makedirs(SHOTS, exist_ok=True)

# The container ships Chromium's shared libs in a private prefix.
if os.path.isdir("/workspace/libroot"):
    os.environ.setdefault("LD_LIBRARY_PATH", "/workspace/libroot")

from playwright.sync_api import sync_playwright  # noqa: E402


def load_key() -> str:
    env_path = os.path.join(ROOT, ".env")
    if not os.path.exists(env_path):
        return ""
    for line in open(env_path, encoding="utf-8"):
        if line.startswith("COINGECKO_API_KEY="):
            return line.split("=", 1)[1].strip().strip('"').strip("'")
    return ""


def server_up() -> bool:
    try:
        with urllib.request.urlopen(BASE + "/api/health", timeout=3) as r:
            return r.status == 200
    except Exception:
        return False


def start_server():
    env = dict(os.environ)
    node_dir = "/workspace/.local/node-v22.18.0-linux-x64/bin"
    if os.path.isdir(node_dir) and node_dir not in env.get("PATH", ""):
        env["PATH"] = node_dir + ":" + env.get("PATH", "")
    log = open(os.path.join(tempfile.gettempdir(), "rangeledger-e2e-server.log"), "w")
    proc = subprocess.Popen(
        ["node", "node_modules/tsx/dist/cli.mjs", "src/server.ts"],
        cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT,
    )
    for _ in range(60):
        if server_up():
            return proc
        if proc.poll() is not None:
            raise SystemExit("server exited during boot; see screenshots/.server.log")
        time.sleep(0.5)
    proc.terminate()
    raise SystemExit("server did not become healthy in 30s")


class Checker:
    def __init__(self):
        self.passed = 0
        self.failed = []

    def check(self, name, cond, detail=""):
        if cond:
            self.passed += 1
            print(f"  ok   {name}")
        else:
            self.failed.append(name + (f" — {detail}" if detail else ""))
            print(f"  FAIL {name}" + (f" — {detail}" if detail else ""))


def wait_plan(page, timeout=90000):
    page.wait_for_selector("#loading", state="hidden", timeout=timeout)
    page.wait_for_function(
        "() => document.querySelector('#kpis').innerText.includes('NET APR')",
        timeout=timeout,
    )


def wait_compare(page, timeout=90000):
    page.wait_for_function(
        """() => {
            const t = document.querySelector('#compare-table tbody');
            return t && t.children.length > 0 && !t.innerText.includes('Comparison unavailable') && !t.innerText.includes('No comparable');
        }""",
        timeout=timeout,
    )


def main():
    key = load_key()
    proc = None
    if not server_up():
        proc = start_server()
    checker = Checker()
    console_errors = []
    page_errors = []
    bad_responses = []
    bodies = []

    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(args=["--force-color-profile=srgb"])
            ctx = browser.new_context(viewport={"width": 1440, "height": 980}, device_scale_factor=1, locale="en-US")
            page = ctx.new_page()

            page.on("console", lambda m: console_errors.append(f"{m.type}: {m.text}") if m.type == "error" else None)
            page.on("pageerror", lambda e: page_errors.append(str(e)))
            page.on("response", lambda r: bad_responses.append(f"{r.status} {r.url}") if r.status >= 400 else None)
            page.on("response", lambda r: bodies.append(r) if r.request.resource_type in ("fetch", "xhr", "document") else None)

            print("\n[1] initial load — SOL/USDC, ±10%, 30d")
            page.goto(BASE + "/", wait_until="domcontentloaded", timeout=60000)
            wait_plan(page)
            wait_compare(page)
            checker.check("console clean on load", not console_errors, "; ".join(console_errors[:3]))
            checker.check("no page errors on load", not page_errors, "; ".join(page_errors[:3]))
            checker.check("hero shows SOL / USDC", "SOL / USDC" in page.inner_text("#hero"))
            checker.check("KPI row populated", len(page.locator("#kpis .kpi").all()) == 6)
            checker.check("price chart rendered", page.locator("#chart-price svg path").count() >= 2)
            checker.check("PnL chart rendered", page.locator("#chart-pnl svg path").count() >= 3)
            checker.check("stress table has 5 rows", page.locator("#stress-table tbody tr").count() == 5)
            checker.check("range scan has 5 bands", page.locator("#scan-table tbody tr").count() == 5)
            checker.check("onchain panel verified", "Orca Whirlpool" in page.inner_text("#onchain-panel"))
            checker.check("attribution visible", "Data by CoinGecko API" in page.inner_text("body"))
            checker.check("no horizontal overflow", page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1"))

            # Hover the price chart — tooltip must appear with a price.
            box = page.locator("#chart-price svg").bounding_box()
            page.mouse.move(box["x"] + box["width"] * 0.55, box["y"] + box["height"] * 0.45)
            page.wait_for_timeout(250)
            tip = page.locator("#tip-price")
            checker.check("chart tooltip works", tip.is_visible() and "Price" in tip.inner_text())
            page.mouse.move(4, 4)

            page.wait_for_timeout(400)
            page.screenshot(path=os.path.join(SHOTS, "01-overview.png"), full_page=True)

            print("\n[2] switch range to ±25%")
            before = page.inner_text("#kpis")
            page.click('#range-chips .range-chip[data-pct="25"]')
            page.wait_for_function(
                "(prev) => document.querySelector('#kpis').innerText !== prev",
                arg=before, timeout=90000,
            )
            wait_plan(page)
            wait_compare(page)
            checker.check("±25% chip is active", page.get_attribute('#range-chips .range-chip[data-pct="25"]', "aria-pressed") == "true")

            print("\n[2b] full-range preset keeps the chart readable")
            page.click('#range-chips .range-chip[data-pct="0"]')
            page.wait_for_function(
                """() => { const r=[...document.querySelectorAll('#scan-table tbody tr')].find(tr=>tr.innerText.includes('Full range')); return !!r && r.innerText.includes('CURRENT'); }""",
                timeout=90000,
            )
            wait_plan(page)
            labels = page.eval_on_selector_all("#chart-price svg text", "els => els.map(e => e.textContent)")
            checker.check("full range does not stretch the price axis", not any("e+" in (t or "") for t in labels), str(labels[:6]))
            page.click('#range-chips .range-chip[data-pct="10"]')
            page.wait_for_function(
                """() => { const r=[...document.querySelectorAll('#scan-table tbody tr')].find(tr=>tr.innerText.includes('±10%')); return !!r && r.innerText.includes('CURRENT'); }""",
                timeout=90000,
            )
            wait_plan(page)

            print("\n[3] switch venue to Raydium via pool picker")
            page.click("#picker-list .picker-item:has-text('Raydium')")
            page.wait_for_function(
                "() => /Raydium/i.test(document.querySelector('#dex-tag').innerText)",
                timeout=90000,
            )
            wait_plan(page)
            checker.check("venue switch updates the desk", "Raydium" in page.inner_text("#dex-tag"))
            checker.check("comparison covers 3 venues", page.locator("#compare-table tbody tr").count() >= 3)

            print("\n[4] custom pair — JUP/USDC")
            page.fill("#custom-query", "JUP/USDC")
            page.click("#custom-form button")
            page.wait_for_function(
                "() => document.querySelector('#pair-title').innerText.includes('JUP')",
                timeout=90000,
            )
            wait_plan(page)
            wait_compare(page)
            checker.check("custom pair loads", "JUP" in page.inner_text("#hero"))
            checker.check("custom pair backtest has numbers", "$" in page.inner_text("#kpis"))
            page.screenshot(path=os.path.join(SHOTS, "02-pair-switch.png"), full_page=False)

            print("\n[5] Blink — build the unsigned memo transaction")
            page.click("#blink-btn")
            page.wait_for_function(
                "() => { const el = document.querySelector('#blink-out'); return el && !el.hidden && el.innerText.includes('plan hash'); }",
                timeout=90000,
            )
            memo = page.inner_text("#blink-out")
            checker.check("Blink preview contains a plan hash", "plan hash" in memo)
            checker.check("memo names the pool and hash", "pool:" in memo and "hash:" in memo)
            checker.check("fee payer is the demo account", DEMO_ACCOUNT in memo)
            page.locator(".blink-panel").screenshot(path=os.path.join(SHOTS, "03-blink.png"))

            print("\n[5b] non-USD quote pair — BONK/SOL")
            page.click('#pair-chips .chip[data-query="BONK / SOL"]')
            page.wait_for_function(
                "() => document.querySelector('#pair-title').innerText.toUpperCase().includes('BONK')",
                timeout=90000,
            )
            wait_plan(page)
            sub = page.inner_text("#chart1-sub").upper()
            checker.check("BONK/SOL loads with a SOL-denominated range", "SOL PER BONK" in sub)
            checker.check("BONK/SOL has quote-price KPIs", "$" in page.inner_text("#kpis"))

            print("\n[6] mobile layout")
            mobile = ctx.new_page()
            mobile.set_viewport_size({"width": 390, "height": 844})
            mobile.goto(BASE + "/", wait_until="domcontentloaded", timeout=60000)
            wait_plan(mobile)
            mobile.wait_for_timeout(600)
            checker.check("mobile has no horizontal overflow", mobile.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 2"))
            mobile.screenshot(path=os.path.join(SHOTS, "04-mobile.png"), full_page=True)
            mobile.close()

            print("\n[7] secret hygiene across the session")
            leaks = 0
            if key:
                for p in bodies:
                    try:
                        text = p.text()
                    except Exception:
                        continue
                    if key in text:
                        leaks += 1
                checker.check("API key absent from every page response", leaks == 0, f"{leaks} leaks")
                checker.check("API key absent from rendered DOM", key not in page.content())
            else:
                print("  (no key in .env, skipping key-leak scan)")

            checker.check("zero console errors for the whole run", not console_errors, "; ".join(console_errors[:4]))
            checker.check("zero page errors for the whole run", not page_errors, "; ".join(page_errors[:4]))
            checker.check("no failed HTTP responses", not bad_responses, "; ".join(bad_responses[:4]))

            browser.close()
    finally:
        if proc:
            proc.terminate()

    print(f"\n{checker.passed} checks passed, {len(checker.failed)} failed")
    if checker.failed:
        for f in checker.failed:
            print("  -", f)
        sys.exit(1)


if __name__ == "__main__":
    main()
