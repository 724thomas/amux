"""딕셔너리 도구 (서브에이전트 3 이 채움)."""

def invert(d):
    """키와 값을 뒤바꾼 새 딕셔너리를 돌려준다."""
    result = {}
    for k, v in d.items():
        result[v] = k
    return result

def merge(a, b):
    """두 딕셔너리를 합친 새 딕셔너리를 돌려준다. 같은 키는 b 의 값이 이긴다."""
    result = dict(a)
    result.update(b)
    return result

def pick(d, keys):
    """주어진 키만 골라낸 새 딕셔너리를 돌려준다."""
    result = {}
    for k in keys:
        if k in d:
            result[k] = d[k]
    return result

def count_by(xs, f):
    """f 의 결과별로 개수를 센 딕셔너리를 돌려준다."""
    counts = {}
    for x in xs:
        key = f(x)
        counts[key] = counts.get(key, 0) + 1
    return counts

def group_by(xs, f):
    """f 의 결과별로 원소를 묶은 딕셔너리를 돌려준다."""
    groups = {}
    for x in xs:
        groups.setdefault(f(x), []).append(x)
    return groups

def deep_get(d, path):
    """점으로 이은 경로(예: 'a.b.c')로 값을 꺼낸다. 경로가 없으면 None 을 돌려준다."""
    cur = d
    for part in path.split('.'):
        if not isinstance(cur, dict) or part not in cur:
            return None
        cur = cur[part]
    return cur

def omit(d, keys):
    """주어진 키를 뺀 새 딕셔너리를 돌려준다."""
    drop = set(keys)
    result = {}
    for k, v in d.items():
        if k not in drop:
            result[k] = v
    return result

def map_values(d, f):
    """각 값에 f 를 적용한 새 딕셔너리를 돌려준다."""
    result = {}
    for k, v in d.items():
        result[k] = f(v)
    return result

def map_keys(d, f):
    """각 키에 f 를 적용한 새 딕셔너리를 돌려준다."""
    result = {}
    for k, v in d.items():
        result[f(k)] = v
    return result

def filter_values(d, f):
    """f(값)이 True 인 항목만 남긴 새 딕셔너리를 돌려준다."""
    result = {}
    for k, v in d.items():
        if f(v):
            result[k] = v
    return result

def deep_set(d, path, value):
    """점으로 이은 경로(예: 'a.b.c')에 값을 넣는다. 중간 딕셔너리는 없으면 만든다."""
    parts = path.split('.')
    cur = d
    for part in parts[:-1]:
        cur = cur.setdefault(part, {})
    cur[parts[-1]] = value
    return d

def flatten_dict(d):
    """중첩 딕셔너리를 점 경로 키의 평평한 딕셔너리로 펴서 돌려준다."""
    result = {}
    for k, v in d.items():
        if isinstance(v, dict):
            for sub_k, sub_v in flatten_dict(v).items():
                result[f"{k}.{sub_k}"] = sub_v
        else:
            result[k] = v
    return result

def unflatten_dict(d):
    """점 경로 키의 평평한 딕셔너리를 다시 중첩 딕셔너리로 만든다."""
    result = {}
    for path, value in d.items():
        parts = path.split('.')
        cur = result
        for part in parts[:-1]:
            cur = cur.setdefault(part, {})
        cur[parts[-1]] = value
    return result

def key_of_max(d):
    """값이 가장 큰 키를 돌려준다. 빈 딕셔너리면 None 을 돌려준다."""
    if not d:
        return None
    return max(d, key=lambda k: d[k])

def sort_by_value(d):
    """값 기준 오름차순으로 정렬한 (키, 값) 튜플 리스트를 돌려준다."""
    items = list(d.items())
    items.sort(key=lambda kv: kv[1])
    return items

def sum_values(d):
    """모든 값을 더한 결과를 돌려준다. 빈 딕셔너리면 0 을 돌려준다."""
    total = 0
    for v in d.values():
        total += v
    return total

def has_all_keys(d, keys):
    """keys 의 모든 키를 d 가 가졌는지 True 또는 False 로 돌려준다."""
    for k in keys:
        if k not in d:
            return False
    return True

def get_or_set(d, key, default):
    """key 가 있으면 그 값을, 없으면 default 를 넣은 뒤 그 값을 돌려준다."""
    if key not in d:
        d[key] = default
    return d[key]

def diff_keys(a, b):
    """a 와 b 중 한쪽에만 있는 키의 집합을 돌려준다."""
    result = set()
    for k in a:
        if k not in b:
            result.add(k)
    for k in b:
        if k not in a:
            result.add(k)
    return result

def common_items(a, b):
    """a 와 b 에 키와 값이 모두 같은 항목만 담은 새 딕셔너리를 돌려준다."""
    result = {}
    for k, v in a.items():
        if k in b and b[k] == v:
            result[k] = v
    return result
