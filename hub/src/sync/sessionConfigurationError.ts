export class SessionConfigurationError extends Error {
    readonly code = 'configuration_partially_applied';
    constructor(message: string, readonly applied: unknown) {
        super(message);
    }
}
