"""LumaLab 1.7.2 studio helpers shared by the browser tests: on phones the track controls live in the mini strip
(tap a track header), the project controls in the session drawer (tap the logo), and a track's FX button opens
Presets & effects, whose "Knobs" link opens the big-knob effects rack."""

async def strip(page, i=0):
    """open the controls of track i when the header does not show them: the 1.8.4 Track mixer panel on phones
    (tap a track header), the 1.7.2 mini strip otherwise"""
    if await page.locator('.tl-row[data-track] .trk-meta [data-act=trackmenu]').count():
        return  # wide header (tablet / desktop / 'Always full'): controls are in the header
    if await page.locator('#tmix').count():
        return
    rows = page.locator('.tl-row[data-track]')
    if await rows.nth(i).locator('.trk-strip').count():
        return
    await rows.nth(i).locator('[data-act=strip]').first.click(); await page.wait_for_timeout(150)

async def controls(page, i=0):
    """where track i's buttons are: its Track mixer row (1.8.4 phones) or its lane row"""
    if await page.locator('#tmix').count():
        return page.locator('#tmix .tmx-row').nth(i)
    return page.locator('.tl-row[data-track]').nth(i)

async def session(page):
    """open the session drawer (project name, save, export, project settings …) when it is hidden"""
    if not await page.locator('.st-bar .st-title').is_visible():
        await page.click('[data-act=session]'); await page.wait_for_timeout(120)

async def close_session(page):
    if await page.locator('.studio.bar-open').count():
        await page.click('[data-act=session]'); await page.wait_for_timeout(120)

async def fx_rack(page, i=0):
    """track FX → Presets & effects → Knobs: the 1.7.0 effects rack (.fxs)"""
    await strip(page, i)
    await (await controls(page, i)).locator('[data-act=fx]:visible').first.click()
    await page.wait_for_selector('.pfx [data-rack]')
    await page.click('.pfx [data-rack]'); await page.wait_for_selector('.fxs.open')

async def track_menu(page, i=0):
    await strip(page, i)
    await (await controls(page, i)).locator('[data-act=trackmenu]').first.click()

async def nav(page, view):
    """press a tab-bar button; on phones the studio hides the tab bar, so leave it with the back arrow first"""
    sel = f'[data-nav={view}]'
    if not await page.locator(sel).is_visible() and await page.locator('.studio .st-back').count():
        await page.click('.studio .st-back'); await page.wait_for_timeout(250)
    if not await page.locator(sel).is_visible():  # 1.7.6: the phone tab bar is Home · Library · Create · Studio · Account
        await page.evaluate(f"window.__lumalab.app.emit('navigate', '{view}')"); await page.wait_for_timeout(250); return
    await page.click(sel)
