"""Check portrait HDC captures of ZTerm's connections or settings page."""
import argparse
from statistics import median

from PIL import Image


def row_background(image, fraction):
    # Ignore the edges and use the median to exclude icons, clock and handle.
    y = round(image.height * fraction)
    samples = (image.getpixel((round(image.width * x / 100), y)) for x in range(10, 91, 2))
    return tuple(median(channel) for channel in zip(*samples))


parser = argparse.ArgumentParser()
parser.add_argument("theme", choices=("dark", "light"))
parser.add_argument("capture")
args = parser.parse_args()
with Image.open(args.capture) as capture:
    image = capture.convert("RGB")
if image.width >= image.height:
    raise SystemExit("Capture the unlocked device in portrait orientation")
header = row_background(image, 0.089)
if (median(header) < 128) != (args.theme == "dark"):
    raise SystemExit(f"Expected {args.theme} page, got header {header}")
bars = {"status": row_background(image, 0.018), "navigation": row_background(image, 0.988)}
print(f"{args.theme} header={header} bars={bars}")
for name, color in bars.items():
    if max(abs(a - b) for a, b in zip(color, header)) > 6:
        raise SystemExit(f"{name} background differs from the app theme")
