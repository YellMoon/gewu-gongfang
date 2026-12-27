#!/usr/bin/env python3
"""Retired CLI. Do not load credentials, deployment code or SSH transports."""

import sys


def main(argv=None) -> int:
    print("MINIAPP_RETIRED", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
