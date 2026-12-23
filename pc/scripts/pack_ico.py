"""Pack the 256px PNG render into a multi-resolution Windows .ico (uses Pillow)."""
from pathlib import Path
from PIL import Image

root = Path(__file__).resolve().parent.parent
base = Image.open(root / "renderer" / "assets" / "icon-256.png").convert("RGBA")
out = root / "build" / "icon.ico"
sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
base.save(out, format="ICO", sizes=sizes)
print(f"wrote {out} ({out.stat().st_size} bytes)")
