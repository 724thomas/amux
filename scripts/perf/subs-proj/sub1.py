"""문자열 도구 (서브에이전트 1 이 채움)."""

def reverse(s):
    """문자열을 뒤집어 돌려준다."""
    result = ""
    for ch in s:
        result = ch + result
    return result

def count_vowels(s):
    """문자열에 들어 있는 모음(aeiou) 개수를 돌려준다."""
    count = 0
    for ch in s.lower():
        if ch in "aeiou":
            count += 1
    return count

def is_palindrome(s):
    """앞뒤로 읽어도 같은 문자열인지 판별한다."""
    cleaned = s.lower()
    reversed_s = cleaned[::-1]
    if cleaned == reversed_s:
        return True
    return False

def title_case(s):
    """단어마다 첫 글자를 대문자로 바꾼 문자열을 돌려준다."""
    words = s.split(" ")
    result = []
    for word in words:
        result.append(word[:1].upper() + word[1:])
    return " ".join(result)

def word_count(s):
    """공백으로 나뉜 단어의 개수를 돌려준다."""
    words = s.split()
    count = 0
    for _ in words:
        count += 1
    return count

def remove_spaces(s):
    """문자열에서 공백을 모두 지운 결과를 돌려준다."""
    result = ""
    for ch in s:
        if not ch.isspace():
            result += ch
    return result

def capitalize_first(s):
    """첫 글자만 대문자로 바꾸고 나머지는 그대로 둔 문자열을 돌려준다."""
    if not s:
        return s
    return s[0].upper() + s[1:]

def count_char(s, c):
    """문자열 s 안에 글자 c 가 몇 번 나오는지 돌려준다."""
    count = 0
    for ch in s:
        if ch == c:
            count += 1
    return count

def is_anagram(a, b):
    """두 문자열이 같은 글자들을 같은 개수만큼 가졌는지 판별한다."""
    if len(a) != len(b):
        return False
    return sorted(a) == sorted(b)

def longest_word(s):
    """공백으로 나뉜 단어 중 가장 긴 단어를 돌려준다."""
    best = ""
    for word in s.split():
        if len(word) > len(best):
            best = word
    return best

def char_freq(s):
    """글자마다 나온 횟수를 담은 딕셔너리를 돌려준다."""
    freq = {}
    for ch in s:
        freq[ch] = freq.get(ch, 0) + 1
    return freq

def snake_to_camel(s):
    """snake_case 문자열을 camelCase 로 바꿔 돌려준다."""
    parts = s.split("_")
    first = parts[0]
    rest = [p[:1].upper() + p[1:] for p in parts[1:]]
    return first + "".join(rest)

def camel_to_snake(s):
    """camelCase 문자열을 snake_case 로 바꿔 돌려준다."""
    result = ""
    for ch in s:
        if ch.isupper():
            result += "_" + ch.lower()
        else:
            result += ch
    return result

def truncate(s, n):
    """길이가 n 을 넘으면 잘라 ... 을 붙여 돌려준다."""
    if len(s) <= n:
        return s
    return s[:n] + "..."

def pad_left(s, n, ch):
    """왼쪽을 ch 로 채워 길이가 n 이 되게 맞춘 문자열을 돌려준다."""
    result = s
    while len(result) < n:
        result = ch + result
    return result

def repeat_words(s, n):
    """단어마다 n 번씩 반복한 문자열을 돌려준다."""
    result = []
    for word in s.split():
        result.append(" ".join([word] * n))
    return " ".join(result)

def remove_duplicate_chars(s):
    """처음 나온 글자만 남기고 같은 글자의 뒤쪽 등장은 지운다."""
    seen = set()
    result = ""
    for ch in s:
        if ch not in seen:
            seen.add(ch)
            result += ch
    return result

def is_numeric(s):
    """문자열이 숫자 글자로만 이뤄졌는지 판별한다."""
    if s == "":
        return False
    for ch in s:
        if not ch.isdigit():
            return False
    return True

def caesar(s, k):
    """알파벳을 k 칸 밀어 카이사르 암호 문자열을 돌려준다."""
    result = ""
    for ch in s:
        base = ord("A") if ch.isupper() else ord("a")
        result += chr((ord(ch) - base + k) % 26 + base) if ch.isalpha() else ch
    return result

def initials(name):
    """이름의 단어마다 첫 글자를 모아 머리글자 문자열을 돌려준다."""
    result = ""
    for word in name.split():
        result += word[0].upper()
    return result
