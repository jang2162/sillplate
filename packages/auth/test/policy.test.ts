import { describe, expect, it } from 'vitest'
import { deriveUsername, normalizeUsername, passwordProblem, usernameProblem } from '../src/policy.ts'

const codeOf = (password: string, names: string[] = ['admin', 'mintage-stamp']) => passwordProblem(password, names)?.code

describe('usernames', () => {
  it('lowercases and checks the shape', () => {
    expect(normalizeUsername('  Admin.One ')).toBe('admin.one')
    for (const ok of ['abc', 'a_b.c-d', '0day', 'a'.repeat(32)]) expect(usernameProblem(ok), ok).toBeNull()
    for (const bad of ['', 'ab', 'a'.repeat(33), '.abc', '-abc', 'a b c', 'a@b.c', '한글이름'])
      expect(usernameProblem(bad)?.path, bad).toBe('username')
  })

  it('derives a free username from an email', () => {
    const taken = new Set(['owner', 'owner-2'])
    expect(deriveUsername('New.Person+tag@example.com', taken)).toBe('new.person-tag')
    expect(deriveUsername('owner@example.com', taken)).toBe('owner-3')
    expect(deriveUsername('jo@example.com', taken)).toBe('jo-user')
    expect(deriveUsername('한글@example.com', taken)).toBe('user')
    expect(deriveUsername(`${'x'.repeat(64)}@example.com`, new Set(['x'.repeat(32)]))).toBe(`${'x'.repeat(30)}-2`)
    for (const source of ['New.Person+tag@example.com', '_a@x', '한글@example.com', `${'x'.repeat(64)}@x`]) {
      expect(usernameProblem(deriveUsername(source, taken)), source).toBeNull()
    }
  })
})

describe('passwords', () => {
  it('counts characters, not bytes, after NFC', () => {
    expect(codeOf('열두글자비밀번호입니다요')).toBeUndefined()
    expect(codeOf('열두글자비밀번호입니다요'.normalize('NFD'))).toBeUndefined()
    expect(codeOf('열한글자비밀번호입니다')).toBe('too_short')
    expect(codeOf('열한글자비밀번호입니다'.normalize('NFD'))).toBe('too_short')
    expect(codeOf('🔑'.repeat(6) + 'abcde')).toBe('too_short')
    expect(codeOf('ab1!'.repeat(33))).toBe('too_long')
  })

  it('refuses common, repetitive and sequential passwords', () => {
    for (const bad of [
      'PasswordPassword',
      'qwertyuiop123',
      'ManchesterUnited',
      'louisvuitton',
      'aaaaaaaaaaaaaa',
      'abcabcabcabcabc',
      '123456789012345',
      'abcdefghijklmnop',
      'zyxwvutsrqponm',
    ]) {
      expect(codeOf(bad), bad).toBe('too_common')
    }
  })

  it('refuses a password that holds the username or the service name', () => {
    expect(codeOf('my-ADMIN-secret-77')).toBe('contains_name')
    expect(codeOf('Mintage-Stamp-2027!')).toBe('contains_name')
  })

  it('accepts an ordinary passphrase', () => {
    for (const ok of ['correct horse battery staple', 'Tr0ub4dor&3-Tr0ub4', 'k3#Vq9!mZx2&Lp']) expect(codeOf(ok), ok).toBeUndefined()
  })
})
