"""리스트 도구 (서브에이전트 2 가 채움)."""

def chunk(xs, n):
    """리스트를 n 개씩 자른 조각들의 리스트를 돌려준다."""
    return [xs[i:i + n] for i in range(0, len(xs), n)]

def flatten(xss):
    """리스트의 리스트를 한 단계 펴서 하나의 리스트로 돌려준다."""
    return [x for xs in xss for x in xs]

def unique(xs):
    """순서를 지키며 중복을 없앤 리스트를 돌려준다."""
    seen = set()
    result = []
    for x in xs:
        if x not in seen:
            seen.add(x)
            result.append(x)
    return result

def rotate(xs, k):
    """앞의 k 개를 뒤로 보낸 새 리스트를 돌려준다."""
    if not xs:
        return []
    k %= len(xs)
    return xs[k:] + xs[:k]

def pairwise(xs):
    """이웃한 두 원소씩 짝지은 튜플 리스트를 돌려준다."""
    return list(zip(xs, xs[1:]))

def max_index(xs):
    """가장 큰 값이 있는 위치(인덱스)를 돌려준다."""
    return max(range(len(xs)), key=lambda i: xs[i])

def min_index(xs):
    """가장 작은 값이 있는 위치(인덱스)를 돌려준다."""
    return min(range(len(xs)), key=lambda i: xs[i])

def sum_even(xs):
    """리스트에서 짝수인 원소만 골라 더한 값을 돌려준다."""
    return sum(x for x in xs if x % 2 == 0)

def take_while(xs, f):
    """f 가 참인 동안 앞에서부터 원소를 모아 돌려준다."""
    result = []
    for x in xs:
        if not f(x):
            break
        result.append(x)
    return result

def drop_while(xs, f):
    """f 가 참인 동안 앞의 원소를 버리고 나머지를 돌려준다."""
    i = 0
    while i < len(xs) and f(xs[i]):
        i += 1
    return xs[i:]

def partition(xs, f):
    """f 가 참인 원소 리스트와 거짓인 원소 리스트를 튜플로 돌려준다."""
    yes = [x for x in xs if f(x)]
    no = [x for x in xs if not f(x)]
    return yes, no

def interleave(a, b):
    """두 리스트를 번갈아 섞는다. 긴 쪽의 남은 원소는 뒤에 붙인다."""
    n = min(len(a), len(b))
    result = []
    for x, y in zip(a, b):
        result.extend([x, y])
    longer = a if len(a) > len(b) else b
    return result + list(longer[n:])

def running_sum(xs):
    """앞에서부터 누적한 합의 리스트를 돌려준다."""
    total = 0
    result = []
    for x in xs:
        total += x
        result.append(total)
    return result

def last_n(xs, n):
    """리스트의 마지막 n 개를 돌려준다. n 이 0 이하이면 빈 리스트."""
    if n <= 0:
        return []
    return xs[max(len(xs) - n, 0):]

def count_if(xs, f):
    """f 를 만족하는 원소의 개수를 돌려준다."""
    return sum(1 for x in xs if f(x))

def find_first(xs, f):
    """f 를 만족하는 첫 원소를 돌려준다. 없으면 None."""
    for x in xs:
        if f(x):
            return x
    return None

def zip_fill(a, b, fill):
    """짧은 쪽을 fill 로 채워 원소를 짝지은 튜플 리스트를 돌려준다."""
    n = max(len(a), len(b))
    a2 = list(a) + [fill] * (n - len(a))
    b2 = list(b) + [fill] * (n - len(b))
    return list(zip(a2, b2))

def window(xs, k):
    """길이 k 짜리 연속 구간(미끄럼 창)들의 리스트를 돌려준다."""
    return [xs[i:i + k] for i in range(len(xs) - k + 1)]

def dedupe_sorted(xs):
    """정렬된 리스트에서 바로 이웃한 중복만 없앤 리스트를 돌려준다."""
    result = []
    for x in xs:
        if not result or result[-1] != x:
            result.append(x)
    return result

def split_at(xs, i):
    """위치 i 에서 리스트를 둘로 나눈 튜플(앞부분, 뒷부분)을 돌려준다."""
    return xs[:i], xs[i:]
