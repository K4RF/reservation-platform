package junsik.reservation.config;

import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.common.TopicPartition;
import org.slf4j.event.Level;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.kafka.listener.ConsumerAwareRecordRecoverer;
import org.springframework.kafka.listener.DeadLetterPublishingRecoverer;
import org.springframework.kafka.listener.DefaultBackOffHandler;
import org.springframework.kafka.listener.DefaultErrorHandler;
import org.springframework.kafka.listener.MessageListenerContainer;
import org.springframework.kafka.listener.RetryListener;
import org.springframework.util.backoff.FixedBackOff;

import junsik.reservation.global.observability.EventMeters;
import junsik.reservation.global.observability.RequestLogs;

@Configuration
@ConditionalOnProperty(
		name = "reservation.kafka.enabled",
		havingValue = "true",
		matchIfMissing = true
)
@EnableConfigurationProperties(ReservationKafkaConsumerProperties.class)
public class KafkaConsumerErrorHandlingConfig {

	@Bean
	DefaultErrorHandler reservationKafkaErrorHandler(
			KafkaTemplate<Object, Object> kafkaTemplate,
			ReservationKafkaConsumerProperties properties, EventMeters meters
	) {
		DeadLetterPublishingRecoverer recoverer = new DeadLetterPublishingRecoverer(
				kafkaTemplate,
				(record, exception) -> new TopicPartition(
						properties.deadLetterTopic(),
						record.partition()
				)
		);
		recoverer.setFailIfSendResultIsError(true);
		recoverer.setWaitForSendResultTimeout(properties.deadLetterPublishTimeout());

		DefaultErrorHandler errorHandler = new DefaultErrorHandler(
				(ConsumerAwareRecordRecoverer) (record, consumer, exception) -> {
					meters.count("consumer.dlt", "attempt", 1);
					recoverer.accept(record, consumer, exception);
				},
				new FixedBackOff(properties.retryBackoff().toMillis(), properties.maxRetries()),
				new DefaultBackOffHandler() {
					@Override
					public void onNextBackOff(MessageListenerContainer container, Exception exception, long interval) {
						meters.count("consumer.retry", "scheduled", 1);
						super.onNextBackOff(container, exception, interval);
					}
				}
		);
		errorHandler.addNotRetryableExceptions(IllegalArgumentException.class);
		errorHandler.setRetryListeners(retryLoggingListener(properties.deadLetterTopic(), meters));
		return errorHandler;
	}

	private RetryListener retryLoggingListener(String deadLetterTopic, EventMeters meters) {
		return new RetryListener() {
			@Override
			public void failedDelivery(
					ConsumerRecord<?, ?> record,
					Exception exception,
					int deliveryAttempt
			) {
				meters.count("consumer.delivery.failure", deliveryAttempt == 1 ? "first" : "redelivery", 1);
				delivery(record, deliveryAttempt == 1 ? "failed" : "retry_failed");
			}

			@Override
			public void recovered(ConsumerRecord<?, ?> record, Exception exception) {
				meters.count("consumer.dlt", "recovered", 1);
				delivery(record, "dlt_recovered");
			}

			@Override
			public void recoveryFailed(
					ConsumerRecord<?, ?> record,
					Exception original,
					Exception failure
			) {
				meters.count("consumer.dlt", "failure", 1);
				delivery(record, "dlt_failed");
			}
		};
	}
	private void delivery(ConsumerRecord<?, ?> record, String outcome) {
		var metadata = record.value() instanceof junsik.reservation.event.reservation.ReservationEvent event
				? event.metadata() : null;
		try (var scope = RequestLogs.scope(null)) {
			RequestLogs.event(Level.WARN, "consumer.delivery", outcome, metadata == null ? null : metadata.eventId(),
					metadata == null ? null : metadata.eventType().name());
		}
	}
}
