"""Genera los íconos del panel (app instalable y avisos) a partir del logo de Cryonox en blanco.
Uso: python3 scripts/iconos.py   (necesita Playwright con Chromium o Chrome, y Pillow)
Fuente: public/img/logo-cryonox-blanco.svg (el mismo del sitio cryonox.mx). Se usa solo el hexágono del logo.
"""
import pathlib, re, asyncio
from PIL import Image
from playwright.async_api import async_playwright

RAIZ = pathlib.Path(__file__).resolve().parent.parent
ICONOS = RAIZ / "public" / "icons"
svg = (RAIZ / "public" / "img" / "logo-cryonox-blanco.svg").read_text()
# El hexágono ocupa x 6–326 del viewBox "6 36 1160 398": se recorta a esa parte.
marca = re.sub(r'viewBox="[^"]+" width="\d+" height="\d+"', 'viewBox="2 32 328 406" width="328" height="406"', svg, count=1)

def html(lado, escala, fondo, radio):
    alto = round(lado * escala)
    return f"""<html><body style="margin:0;background:transparent">
<div id="i" style="width:{lado}px;height:{lado}px;display:grid;place-items:center;background:{fondo};border-radius:{radio}">
<div style="height:{alto}px;width:{round(alto*328/406)}px">{marca.replace('width="328" height="406"', 'width="100%" height="100%"')}</div></div></body></html>"""

FONDO = "radial-gradient(ellipse 95% 95% at 100% 0%,#15304A 0%,#0C1D30 55%,#081623 100%)"

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        pg = await b.new_page(device_scale_factor=1)
        async def hacer(nombre, lado, escala, fondo=FONDO, radio="0"):
            await pg.set_viewport_size({"width": lado, "height": lado})
            await pg.set_content(html(lado, escala, fondo, radio))
            await pg.locator("#i").screenshot(path=str(ICONOS / nombre), omit_background=True)
        await hacer("panel-192.png", 192, 0.62)
        await hacer("panel-512.png", 512, 0.62)
        await hacer("panel-maskable-512.png", 512, 0.46)
        await hacer("apple-touch-icon.png", 180, 0.6)
        await hacer("badge-96.png", 96, 0.82, fondo="transparent")
        await b.close()
    for f in ICONOS.glob("*.png"):
        Image.open(f).save(f, optimize=True)

asyncio.run(main())
