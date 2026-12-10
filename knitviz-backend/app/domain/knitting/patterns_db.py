from __future__ import annotations

PATTERNS_DB: list[dict] = [
    {
        "id": "classic-scarf",
        "name": "Garter Rib Scarf",
        "tags": ["scarf", "flat", "rib", "beginner", "winter"],
        "description": "Flat 16-stitch scarf with K2, P2 ribbing.",
        "pattern": {
            "name": "Garter Rib Scarf",
            "cast_on": 16,
            "mode": "FLAT",
            "color": "#2563eb",
            "sections": [
                {
                    "kind": "repeat_rows",
                    "times": 8,
                    "rows": [
                        {
                            "steps": [
                                {
                                    "kind": "repeat",
                                    "times": 4,
                                    "steps": [
                                        {"stitch": "knit", "count": 2},
                                        {"stitch": "purl", "count": 2},
                                    ],
                                }
                            ]
                        }
                    ],
                },
                {"kind": "row", "steps": [{"kind": "stitch", "stitch": "bind_off", "count": 16}]},
            ],
        },
    },
    {
        "id": "cozy-socks",
        "name": "Mini Ribbed Sock Tube",
        "tags": ["socks", "sock", "round", "cuff", "rib"],
        "description": "In-the-round 16-stitch sock cuff and leg.",
        "pattern": {
            "name": "Mini Ribbed Sock Tube",
            "cast_on": 16,
            "mode": "ROUND",
            "color": "#059669",
            "sections": [
                {
                    "kind": "repeat_rows",
                    "times": 4,
                    "rows": [
                        {
                            "steps": [
                                {
                                    "kind": "repeat",
                                    "times": 4,
                                    "steps": [
                                        {"stitch": "knit", "count": 2},
                                        {"stitch": "purl", "count": 2},
                                    ],
                                }
                            ]
                        }
                    ],
                },
                {
                    "kind": "repeat_rows",
                    "times": 6,
                    "rows": [{"steps": [{"kind": "stitch", "stitch": "knit", "count": 16}]}],
                },
            ],
        },
    },
    {
        "id": "mini-hat",
        "name": "Mini Beanie Hat",
        "tags": ["hat", "beanie", "round", "decrease", "crown"],
        "description": "In-the-round 16-stitch hat with K2P2 brim and k2tog crown decreases.",
        "pattern": {
            "name": "Mini Beanie Hat",
            "cast_on": 16,
            "mode": "ROUND",
            "color": "#3b5998",
            "sections": [
                {
                    "kind": "repeat_rows",
                    "times": 3,
                    "rows": [
                        {
                            "steps": [
                                {
                                    "kind": "repeat",
                                    "times": 4,
                                    "steps": [
                                        {"stitch": "knit", "count": 2},
                                        {"stitch": "purl", "count": 2},
                                    ],
                                }
                            ]
                        }
                    ],
                },
                {
                    "kind": "repeat_rows",
                    "times": 3,
                    "rows": [{"steps": [{"kind": "stitch", "stitch": "knit", "count": 16}]}],
                },
                {
                    "kind": "row",
                    "steps": [
                        {
                            "kind": "repeat",
                            "times": 4,
                            "steps": [{"stitch": "knit", "count": 2}, {"stitch": "k2tog", "count": 1}],
                        }
                    ],
                },
                {
                    "kind": "row",
                    "steps": [
                        {
                            "kind": "repeat",
                            "times": 4,
                            "steps": [{"stitch": "knit", "count": 1}, {"stitch": "k2tog", "count": 1}],
                        }
                    ],
                },
                {
                    "kind": "row",
                    "steps": [{"kind": "stitch", "stitch": "k2tog", "count": 4}],
                },
            ],
        },
    },
    {
        "id": "eyelet-lace",
        "name": "Simple Eyelet Lace",
        "tags": ["lace", "eyelet", "flat", "yo", "k2tog"],
        "description": "Flat 14-stitch eyelet lace swatch with yarn-over and k2tog.",
        "pattern": {
            "name": "Simple Eyelet Lace",
            "cast_on": 14,
            "mode": "FLAT",
            "color": "#db2777",
            "sections": [
                {
                    "kind": "repeat_rows",
                    "times": 3,
                    "rows": [
                        {
                            "steps": [
                                {"kind": "stitch", "stitch": "knit", "count": 1},
                                {
                                    "kind": "repeat",
                                    "times": 4,
                                    "steps": [
                                        {"stitch": "yo", "count": 1},
                                        {"stitch": "k2tog", "count": 1},
                                        {"stitch": "knit", "count": 1},
                                    ],
                                },
                                {"kind": "stitch", "stitch": "knit", "count": 1},
                            ]
                        },
                        {
                            "steps": [
                                {"kind": "stitch", "stitch": "knit", "count": 1},
                                {"kind": "stitch", "stitch": "purl", "count": 12},
                                {"kind": "stitch", "stitch": "knit", "count": 1},
                            ]
                        },
                    ],
                }
            ],
        },
    },
    {
        "id": "seed-stitch",
        "name": "Seed Stitch Swatch",
        "tags": ["seed", "swatch", "flat", "textured"],
        "description": "Flat 11-stitch seed stitch swatch.",
        "pattern": {
            "name": "Seed Stitch Swatch",
            "cast_on": 11,
            "mode": "FLAT",
            "color": "#d97706",
            "sections": [
                {
                    "kind": "repeat_rows",
                    "times": 8,
                    "rows": [
                        {
                            "steps": [
                                {
                                    "kind": "repeat",
                                    "times": 5,
                                    "steps": [
                                        {"stitch": "knit", "count": 1},
                                        {"stitch": "purl", "count": 1},
                                    ],
                                },
                                {"kind": "stitch", "stitch": "knit", "count": 1},
                            ]
                        }
                    ],
                }
            ],
        },
    },
]


def search_patterns(query: str, limit: int = 5) -> list[dict]:
    terms = [part.strip().lower() for part in query.split() if part.strip()]
    scored: list[tuple[int, dict]] = []
    for entry in PATTERNS_DB:
        haystack = " ".join([entry["id"], entry["name"], entry["description"], *entry["tags"]]).lower()
        score = sum(1 for term in terms if term in haystack) if terms else 1
        if score > 0:
            scored.append((score, entry))
    scored.sort(key=lambda item: (-item[0], item[1]["name"]))
    return [
        {
            "id": item["id"],
            "name": item["name"],
            "tags": item["tags"],
            "description": item["description"],
            "pattern": item["pattern"],
        }
        for _, item in scored[: max(1, min(limit, 10))]
    ]
