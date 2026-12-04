const { randomUUID } = require('node:crypto')

const { VALIDATION } = require('../constants/errors')
const { processEvent } = require('../inbound')
const { validateEvent } = require('./validate-event')
const { sendAlert } = require('./send-alert')

const alertTypes = require('../constants/alert-types')
const source = require('../constants/source')

let lastAlertTriggered = null

const oneHourInSeconds = 3600000

const processEventMessage = async (message, receiver) => {
  const event = message.body

  let processingCompleted = false

  try {
    console.log(`Event received: ${event.id}, type: ${event.type}, source: ${event.source}`)

    validateEvent(event)

    await processEvent(event)

    processingCompleted = true

    await receiver.completeMessage(message)
  } catch (err) {
    const errorType = processingCompleted
      ? 'ACKNOWLEDGEMENT'
      : 'PROCESSING'

    if (processingCompleted) {
      console.error('Service Bus message acknowledgement failed:', err)
    } else {
      console.error('Unable to process event:', err)
    }

    console.error('Failed message details:', {
      messageId: message.messageId,
      deliveryCount: message.deliveryCount,
      sequenceNumber: message.sequenceNumber?.toString(),
      eventId: event?.id,
      errorCode: err.code,
      errorType
    })

    if (
      !lastAlertTriggered ||
      lastAlertTriggered + oneHourInSeconds < Date.now()
    ) {
      const alert = {
        type: alertTypes.EVENT_SAVE_ALERT,
        source: source.SOURCE,
        id: message.id ?? randomUUID(),
        time: new Date().toISOString(),
        data: { ...event?.data }
      }

      alert.data.message = processingCompleted
        ? `Event processed successfully but Service Bus acknowledgement failed: ${err.message}`
        : `Error processing event: ${err.message}`

      alert.data.context = err.category
      alert.data.errorType = errorType
      alert.data.originalEvent = event

      await sendAlert(alert)

      lastAlertTriggered = Date.now()
    }

    if (err.category === VALIDATION && !processingCompleted) {
      await receiver.deadLetterMessage(message)
    }
  }
}

module.exports = {
  processEventMessage
}
