"""Puts the app modules on sys.path: ../app in the repo, .. in the image (/app/tests → /app)."""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
for p in (os.path.join(HERE, "..", "app"), os.path.join(HERE, "..")):
    p = os.path.normpath(p)
    if os.path.exists(os.path.join(p, "packs.py")) and p not in sys.path:
        sys.path.insert(0, p)
