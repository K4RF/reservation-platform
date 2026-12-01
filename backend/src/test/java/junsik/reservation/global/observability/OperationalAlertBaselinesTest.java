package junsik.reservation.global.observability;

import static org.assertj.core.api.Assertions.assertThat;

import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.support.StaticListableBeanFactory;

class OperationalAlertBaselinesTest {

	@Test
	void observesFirstFailureWithoutFabricatingCacheMetricsWhenDisabledOrRecordingFakeLatency() {
		var meters = new SimpleMeterRegistry();
		try {
			var beans = new StaticListableBeanFactory();
			beans.addBean("registry", meters);
			var operations = new OperationalMeters(true, true, beans.getBeanProvider(MeterRegistry.class));
			operations.afterSingletonsInstantiated();
			var errors = meters.get("reservation.cache.errors").tags("cache", "room-detail", "operation", "get").counter();
			var wait = meters.get("reservation.creation.lock.wait").tag("outcome", "redis_failure").timer();
			assertThat(errors.count()).isZero();
			assertThat(wait.count()).isZero();
			operations.cacheError("room-detail", OperationalMeters.CacheOperation.GET);
			operations.lockWait(0, 1000, OperationalMeters.Acquire.REDIS_FAILURE);
			assertThat(errors.count()).isOne();
			assertThat(wait.count()).isOne();
			assertThat(meters.find("reservation.cache.lookup").meters()).isEmpty();
		} finally {
			meters.close();
		}
	}

	@Test
	void doesNotRegisterBaselinesForDisabledFeatures() {
		var meters = new SimpleMeterRegistry();
		try {
			var beans = new StaticListableBeanFactory();
			beans.addBean("registry", meters);
			new OperationalMeters(false, true, beans.getBeanProvider(MeterRegistry.class)).afterSingletonsInstantiated();
			assertThat(meters.getMeters()).isEmpty();
			new OperationalMeters(true, false, beans.getBeanProvider(MeterRegistry.class)).afterSingletonsInstantiated();
			assertThat(meters.find("reservation.cache.errors").meters()).isEmpty();
			assertThat(meters.get("reservation.creation.lock.hold").tag("outcome", "redis_failure").timer().count()).isZero();
		} finally {
			meters.close();
		}
	}
}
