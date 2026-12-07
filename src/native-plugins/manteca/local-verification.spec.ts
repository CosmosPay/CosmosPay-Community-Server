import { ApiErrorCode } from '@/common/errors/api-error';
import { UpstreamStatusError } from '@/common/upstream-http';
import {
  isIdentityConflict,
  mantecaRefusal,
  readTasks,
  readUser,
  storedTasks,
  taxIdHint,
  toVerificationView,
} from '@/native-plugins/manteca/local-verification';

const refusal = (status: number, text: string) =>
  new UpstreamStatusError('Manteca', status, null, ['internalStatus'], text);

describe('local verification rules', () => {
  describe('readUser', () => {
    it('reads a creation’s answer (`user` nested) and keeps only the known tasks', () => {
      const snapshot = readUser({
        user: {
          numberId: 10001,
          externalId: 'ver_1',
          email: 'ana@example.com',
          status: 'ONBOARDING',
          updatedAt: '2026-12-03T12:00:00.000Z',
          onboarding: {
            IDENTITY_VALIDATION: { required: true, status: 'PENDING' },
            EMAIL_VALIDATION: { required: false, status: 'COMPLETED' },
            SOMETHING_NEW: { required: true, status: 'PENDING' },
            SELFIE_VALIDATION: 'not an object',
          },
        },
        person: { legalId: '20123456786' },
      });
      expect(snapshot).toEqual({
        numberId: '10001',
        externalId: 'ver_1',
        status: 'onboarding',
        tasks: {
          EMAIL_VALIDATION: { required: false, status: 'completed' },
          IDENTITY_VALIDATION: { required: true, status: 'pending' },
        },
        updatedAt: new Date('2026-12-03T12:00:00.000Z'),
      });
    });

    it('reads a user record directly, and an active user', () => {
      expect(readUser({ numberId: '7', status: 'active' }).status).toBe(
        'active',
      );
      expect(readUser({ numberId: '7', status: 'INACTIVE' }).status).toBe(
        'inactive',
      );
    });

    it('leaves a missing or unknown status null and missing tasks empty, so a partial event erases nothing', () => {
      const snapshot = readUser({ numberId: '7', status: 'SOMETHING' });
      expect(snapshot.status).toBeNull();
      expect(readUser({ numberId: '7' }).status).toBeNull();
      expect(snapshot.tasks).toEqual({});
      expect(snapshot.updatedAt).toBeNull();
    });

    it('reads anything that is not an object as an empty user', () => {
      expect(readUser(null)).toEqual({
        numberId: null,
        externalId: null,
        status: null,
        tasks: {},
        updatedAt: null,
      });
    });

    it('drops an unreadable updatedAt', () => {
      expect(readUser({ updatedAt: 'yesterday' }).updatedAt).toBeNull();
    });
  });

  it('reads an unknown task status as pending, and `required` only when it is true', () => {
    expect(
      readTasks({
        IDENTITY_VALIDATION: { required: 'yes', status: 'WEIRD' },
      }),
    ).toEqual({ IDENTITY_VALIDATION: { required: false, status: 'pending' } });
    expect(readTasks('nope')).toEqual({});
    expect(
      storedTasks({ SELFIE_VALIDATION: { required: true, status: 'failed' } }),
    ).toEqual({
      SELFIE_VALIDATION: { required: true, status: 'failed' },
    });
  });

  describe('toVerificationView', () => {
    it('answers `none` without a row', () => {
      expect(toVerificationView(null)).toEqual({
        status: 'none',
        country: null,
        taxIdHint: null,
        tasks: [],
        pendingTasks: [],
        updatedAt: null,
      });
    });

    it('publishes the tasks by their own names, in a fixed order, and lists the required ones not completed', () => {
      const updatedAt = new Date('2026-12-03T12:00:00.000Z');
      expect(
        toVerificationView({
          status: 'onboarding',
          country: 'AR',
          taxIdHint: '786',
          updatedAt,
          tasks: {
            IDENTITY_VALIDATION: { required: true, status: 'in_progress' },
            EMAIL_VALIDATION: { required: true, status: 'completed' },
            SELFIE_VALIDATION: { required: false, status: 'pending' },
          },
        }),
      ).toEqual({
        status: 'onboarding',
        country: 'AR',
        taxIdHint: '786',
        tasks: [
          { task: 'email_validation', required: true, status: 'completed' },
          { task: 'identity_document', required: true, status: 'in_progress' },
          { task: 'selfie', required: false, status: 'pending' },
        ],
        pendingTasks: ['identity_document'],
        updatedAt,
      });
    });

    it('reads a stored status it does not know as onboarding', () => {
      expect(
        toVerificationView({
          status: 'weird',
          country: 'AR',
          taxIdHint: '786',
          tasks: null,
          updatedAt: new Date(),
        }).status,
      ).toBe('onboarding');
    });
  });

  it('keeps the last three digits of a tax id', () => {
    expect(taxIdHint('20-12345678-6')).toBe('786');
    expect(taxIdHint('123.456.789-09')).toBe('909');
  });

  it('tells a person who already exists at the provider from other refusals', () => {
    expect(
      isIdentityConflict(refusal(409, '{"internalStatus":"USER_EXISTS"}')),
    ).toBe(true);
    expect(
      isIdentityConflict(
        refusal(409, '{"internalStatus":"USER_EXISTS_EMAIL"}'),
      ),
    ).toBe(true);
    expect(
      isIdentityConflict(refusal(409, '{"internalStatus":"PERSON_EXISTS"}')),
    ).toBe(true);
    expect(isIdentityConflict(refusal(409, '{"internalStatus":"OTHER"}'))).toBe(
      false,
    );
    expect(
      isIdentityConflict(refusal(400, '{"internalStatus":"USER_EXISTS"}')),
    ).toBe(false);
  });

  describe('mantecaRefusal', () => {
    it('withholds why a person cannot be verified', () => {
      for (const word of ['IS_DEAD', 'IS_UNDER_AGE', 'IS_IN_LISTS']) {
        const error = mantecaRefusal(
          refusal(400, `{"internalStatus":"${word}","message":"20123456786"}`),
        );
        expect(error.code).toBe(ApiErrorCode.IdentityRefused);
        expect(error.getStatus()).toBe(400);
        expect(error.message).not.toMatch(/\d{5}|DEAD|AGE|LIST/i);
      }
    });

    it('answers another refusal as provider_error, never with the provider’s text', () => {
      const error = mantecaRefusal(
        refusal(400, '{"message":"legalId 20123456786 is invalid"}'),
      );
      expect(error.code).toBe(ApiErrorCode.ProviderError);
      expect(error.message).not.toContain('20123456786');
      expect(
        mantecaRefusal(refusal(422, '{}'), 'Upload refused.').message,
      ).toBe('Upload refused.');
    });

    it('answers a refused key or an unknown company as misconfigured', () => {
      for (const failure of [
        refusal(401, '{}'),
        refusal(403, '{}'),
        refusal(404, '{"internalStatus":"COMPANY_NF"}'),
      ]) {
        expect(mantecaRefusal(failure).code).toBe(ApiErrorCode.Misconfigured);
      }
    });

    it('answers the provider busy or failing as local_payments_unavailable', () => {
      for (const status of [404, 429, 500, 503]) {
        const error = mantecaRefusal(refusal(status, '{}'));
        expect(error.code).toBe(ApiErrorCode.LocalPaymentsUnavailable);
        expect(error.getStatus()).toBe(503);
      }
    });
  });
});
