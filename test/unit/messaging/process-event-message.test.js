const { VALIDATION } = require('../../../app/constants/errors')

jest.mock('../../../app/inbound')
const { processEvent: mockProcessEvent } = require('../../../app/inbound')

jest.mock('../../../app/messaging/validate-event')
const { validateEvent: mockValidateEvent } = require('../../../app/messaging/validate-event')

jest.mock('../../../app/messaging/send-alert')
const { sendAlert: mockSendAlert } = require('../../../app/messaging/send-alert')

const alertTypes = require('../../../app/constants/alert-types')

const message = {
  body: require('../../mocks/events/event'),
  messageId: 'test-message-id',
  deliveryCount: 1,
  sequenceNumber: 123,
  lockedUntilUtc: new Date('2030-01-01T00:05:00Z')
}

const { processEventMessage } = require('../../../app/messaging/process-event-message')

const receiver = {
  completeMessage: jest.fn(),
  deadLetterMessage: jest.fn()
}

const oneHour = 3600000

let testTime = new Date('2030-01-01T00:00:00Z').getTime()

describe('process event message', () => {
  beforeEach(() => {
    jest.resetAllMocks()

    jest.useFakeTimers()

    testTime += oneHour * 2
    jest.setSystemTime(testTime)

    mockProcessEvent.mockResolvedValue(undefined)
    mockSendAlert.mockResolvedValue(undefined)
    receiver.completeMessage.mockResolvedValue(undefined)
    receiver.deadLetterMessage.mockResolvedValue(undefined)
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  test('validates and processes message', async () => {
    await processEventMessage(message, receiver)

    expect(mockValidateEvent).toHaveBeenCalledWith(message.body)
    expect(mockProcessEvent).toHaveBeenCalledWith(message.body)
    expect(receiver.completeMessage).toHaveBeenCalledWith(message)

    expect(receiver.deadLetterMessage).not.toHaveBeenCalled()
    expect(mockSendAlert).not.toHaveBeenCalled()
  })

  describe('validation errors', () => {
    beforeEach(() => {
      mockValidateEvent.mockImplementation(() => {
        const err = new Error('Validation error')
        err.category = VALIDATION
        throw err
      })
    })

    test('dead letters message if validation throws', async () => {
      await processEventMessage(message, receiver)

      expect(mockProcessEvent).not.toHaveBeenCalled()
      expect(receiver.completeMessage).not.toHaveBeenCalled()
      expect(receiver.deadLetterMessage).toHaveBeenCalledWith(message)
    })

    test('sends processing alert on validation error', async () => {
      await processEventMessage(message, receiver)

      expect(mockSendAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          type: alertTypes.EVENT_SAVE_ALERT,
          source: expect.any(String),
          id: expect.any(String),
          data: expect.objectContaining({
            message: expect.stringContaining('Validation error'),
            errorType: 'PROCESSING',
            context: VALIDATION,
            originalEvent: message.body
          })
        })
      )
    })
  })

  describe('processing errors', () => {
    beforeEach(() => {
      mockProcessEvent.mockRejectedValue(
        new Error('Processing error')
      )
    })

    test('does not complete or dead letter message on processing error', async () => {
      await processEventMessage(message, receiver)

      expect(receiver.completeMessage).not.toHaveBeenCalled()
      expect(receiver.deadLetterMessage).not.toHaveBeenCalled()
    })

    test('sends processing alert on processing error', async () => {
      await processEventMessage(message, receiver)

      expect(mockSendAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          type: alertTypes.EVENT_SAVE_ALERT,
          source: expect.any(String),
          id: expect.any(String),
          data: expect.objectContaining({
            message: 'Error processing event: Processing error',
            errorType: 'PROCESSING',
            originalEvent: message.body
          })
        })
      )
    })

    test('does not send another alert within one hour', async () => {
      await processEventMessage(message, receiver)

      expect(mockSendAlert).toHaveBeenCalledTimes(1)

      jest.advanceTimersByTime(oneHour - 1000)

      await processEventMessage(message, receiver)

      expect(mockSendAlert).toHaveBeenCalledTimes(1)
    })

    test('sends another alert after one hour', async () => {
      await processEventMessage(message, receiver)

      expect(mockSendAlert).toHaveBeenCalledTimes(1)

      jest.advanceTimersByTime(oneHour + 1000)

      await processEventMessage(message, receiver)

      expect(mockSendAlert).toHaveBeenCalledTimes(2)
    })
  })

  describe('acknowledgement errors', () => {
    beforeEach(() => {
      const error = new Error('The lock supplied is invalid')
      error.code = 'MessageLockLost'

      receiver.completeMessage.mockRejectedValue(error)
    })

    test('processes event before attempting acknowledgement', async () => {
      await processEventMessage(message, receiver)

      expect(mockValidateEvent).toHaveBeenCalledWith(message.body)
      expect(mockProcessEvent).toHaveBeenCalledWith(message.body)
      expect(receiver.completeMessage).toHaveBeenCalledWith(message)
    })

    test('does not dead letter message on acknowledgement failure', async () => {
      await processEventMessage(message, receiver)

      expect(receiver.deadLetterMessage).not.toHaveBeenCalled()
    })

    test('sends acknowledgement-specific alert', async () => {
      await processEventMessage(message, receiver)

      expect(mockSendAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          type: alertTypes.EVENT_SAVE_ALERT,
          source: expect.any(String),
          id: expect.any(String),
          data: expect.objectContaining({
            message: expect.stringContaining(
              'Event processed successfully but Service Bus acknowledgement failed'
            ),
            errorType: 'ACKNOWLEDGEMENT',
            originalEvent: message.body
          })
        })
      )
    })

    test('includes the original Service Bus error message', async () => {
      await processEventMessage(message, receiver)

      expect(mockSendAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            message: expect.stringContaining(
              'The lock supplied is invalid'
            )
          })
        })
      )
    })

    test('does not send another acknowledgement alert within one hour', async () => {
      await processEventMessage(message, receiver)

      expect(mockSendAlert).toHaveBeenCalledTimes(1)

      jest.advanceTimersByTime(oneHour - 1000)

      await processEventMessage(message, receiver)

      expect(mockSendAlert).toHaveBeenCalledTimes(1)
    })
  })
})
