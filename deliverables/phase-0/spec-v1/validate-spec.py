#!/usr/bin/env python3
import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def resolve_pointer(document, pointer: str):
    if not pointer.startswith('#/'):
        raise ValueError(f'external or unsupported ref: {pointer}')
    current = document
    for token in pointer[2:].split('/'):
        token = token.replace('~1', '/').replace('~0', '~')
        if not isinstance(current, dict) or token not in current:
            raise KeyError(pointer)
        current = current[token]
    return current


def check_refs(document) -> list[str]:
    failures = []
    def walk(value):
        if isinstance(value, dict):
            for key, item in value.items():
                if key == '$ref' and isinstance(item, str):
                    try:
                        resolve_pointer(document, item)
                    except (KeyError, ValueError) as error:
                        failures.append(f'unresolved ref {error}')
                else:
                    walk(item)
        elif isinstance(value, list):
            for item in value:
                walk(item)
    walk(document)
    return failures


def check_unevaluated_placement(value, path='#') -> list[str]:
    """Reject unevaluatedProperties inside allOf branches that cannot see sibling $ref properties."""
    failures = []
    if isinstance(value, dict):
        branches = value.get('allOf')
        if isinstance(branches, list) and any(isinstance(branch, dict) and '$ref' in branch for branch in branches):
            for index, branch in enumerate(branches):
                if isinstance(branch, dict) and 'unevaluatedProperties' in branch:
                    failures.append(
                        f'{path}/allOf/{index}: unevaluatedProperties cannot see sibling $ref properties'
                    )
        for key, item in value.items():
            failures.extend(check_unevaluated_placement(item, f'{path}/{key}'))
    elif isinstance(value, list):
        for index, item in enumerate(value):
            failures.extend(check_unevaluated_placement(item, f'{path}/{index}'))
    return failures


def main() -> int:
    ref_failures = []
    placement_failures = []
    for name in ['case-format-v1.schema.json', 'operation-intent.schema.json']:
        document = json.loads((ROOT / name).read_text())
        ref_failures.extend(f'{name}: {item}' for item in check_refs(document))
        placement_failures.extend(f'{name}: {item}' for item in check_unevaluated_placement(document))
    failures = ref_failures + placement_failures
    codes = json.loads((ROOT / 'error-codes.json').read_text())['groups']
    flat = [code for group in codes.values() for code in group]
    codes_unique = len(flat) == len(set(flat))
    if not codes_unique:
        failures.append('error-codes.json: duplicate error code')
    vectors = json.loads((ROOT / 'canonical-json-vectors.json').read_text())
    for vector in vectors:
        canonical = vector['canonical'].encode('utf-8')
        actual = 'sha256:' + hashlib.sha256(canonical).hexdigest()
        if actual != vector['canonicalSha256']:
            failures.append(f"vector {vector['name']}: digest does not match canonical UTF-8 bytes")
    result = {
        'schemaRefsValid': not ref_failures,
        'errorCodesUnique': codes_unique,
        'goldenVectors': len(vectors),
        'passed': not failures,
        'failures': failures,
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if not failures else 1


if __name__ == '__main__':
    raise SystemExit(main())
