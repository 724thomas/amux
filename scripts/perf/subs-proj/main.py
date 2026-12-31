"""수학 도구 (부모 에이전트가 채움)."""

def gcd(a, b):
    """두 수의 최대공약수를 구한다 (유클리드 호제법)."""
    while b:
        a, b = b, a % b
    return abs(a)

def lcm(a, b):
    """두 수의 최소공배수를 구한다."""
    if a == 0 or b == 0:
        return 0
    return abs(a * b) // gcd(a, b)

def is_prime(n):
    """n 이 소수이면 True 를 돌려준다."""
    if n < 2:
        return False
    i = 2
    while i * i <= n:
        if n % i == 0:
            return False
        i += 1
    return True

def fib(n):
    """n 번째 피보나치 수를 구한다 (fib(0)=0, fib(1)=1)."""
    a, b = 0, 1
    for _ in range(n):
        a, b = b, a + b
    return a

def factorial(n):
    """n! 을 구한다 (0! = 1)."""
    result = 1
    for i in range(2, n + 1):
        result *= i
    return result

def mean(xs):
    """숫자 리스트의 평균을 구한다 (빈 리스트면 ValueError)."""
    if not xs:
        raise ValueError("mean of empty list")
    return sum(xs) / len(xs)

def median(xs):
    """숫자 리스트의 중앙값을 구한다 (빈 리스트면 ValueError)."""
    if not xs:
        raise ValueError("median of empty list")
    s = sorted(xs)
    mid = len(s) // 2
    if len(s) % 2:
        return s[mid]
    return (s[mid - 1] + s[mid]) / 2

def mode(xs):
    """가장 자주 나오는 값을 구한다 (동률이면 먼저 나온 값)."""
    if not xs:
        raise ValueError("mode of empty list")
    counts = {}
    for x in xs:
        counts[x] = counts.get(x, 0) + 1
    return max(xs, key=lambda x: counts[x])

def variance(xs):
    """모집단 분산을 구한다 (각 값과 평균 차이의 제곱 평균)."""
    if not xs:
        raise ValueError("variance of empty list")
    m = mean(xs)
    return sum((x - m) ** 2 for x in xs) / len(xs)

def std_dev(xs):
    """표준편차를 구한다 (분산의 제곱근)."""
    return variance(xs) ** 0.5

def clamp(x, lo, hi):
    """x 를 [lo, hi] 범위 안으로 잘라 돌려준다."""
    if lo > hi:
        raise ValueError("lo must be <= hi")
    return max(lo, min(x, hi))

def sign(x):
    """x 가 양수면 1, 음수면 -1, 0 이면 0 을 돌려준다."""
    if x > 0:
        return 1
    if x < 0:
        return -1
    return 0

def digit_sum(n):
    """각 자리 숫자의 합을 구한다 (음수는 절댓값 기준)."""
    total = 0
    for ch in str(abs(n)):
        total += int(ch)
    return total

def reverse_number(n):
    """숫자를 거꾸로 뒤집는다 (120 -> 21, 음수는 부호 유지)."""
    sign_part = -1 if n < 0 else 1
    reversed_digits = str(abs(n))[::-1]
    return sign_part * int(reversed_digits)

def is_perfect(n):
    """n 이 완전수(자기를 뺀 약수의 합이 n)이면 True 를 돌려준다."""
    if n < 2:
        return False
    total = 1
    i = 2
    while i * i <= n:
        if n % i == 0:
            total += i
            if i != n // i:
                total += n // i
        i += 1
    return total == n

def divisors(n):
    """n 의 약수를 오름차순 리스트로 돌려준다 (n 이 1 이상일 때)."""
    if n < 1:
        raise ValueError("n must be >= 1")
    small = []
    large = []
    i = 1
    while i * i <= n:
        if n % i == 0:
            small.append(i)
            if i != n // i:
                large.append(n // i)
        i += 1
    return small + large[::-1]

def power_mod(b, e, m):
    """b 의 e 제곱을 m 으로 나눈 나머지를 구한다 (반복 제곱법)."""
    if m == 1:
        return 0
    result = 1
    b %= m
    while e > 0:
        if e & 1:
            result = (result * b) % m
        b = (b * b) % m
        e >>= 1
    return result

def int_sqrt(n):
    """n 의 정수 제곱근(내림)을 구한다 (이분 탐색)."""
    if n < 0:
        raise ValueError("n must be >= 0")
    lo, hi = 0, n
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if mid * mid <= n:
            lo = mid
        else:
            hi = mid - 1
    return lo

def collatz_steps(n):
    """콜라츠 수열이 1 에 닿기까지의 단계 수를 센다 (n 이 1 이상일 때)."""
    if n < 1:
        raise ValueError("n must be >= 1")
    steps = 0
    while n != 1:
        n = n // 2 if n % 2 == 0 else 3 * n + 1
        steps += 1
    return steps

def binomial(n, k):
    """이항계수 C(n, k) 를 구한다 (k 가 범위 밖이면 0)."""
    if k < 0 or k > n:
        return 0
    k = min(k, n - k)
    result = 1
    for i in range(1, k + 1):
        result = result * (n - k + i) // i
    return result
# 대기 측정
# 대기 측정 1794327607999
# 팝업 먼저 1795434158448
# 키보드 되돌리기 1795742316655
# 키보드 되돌리기 1795742362606
