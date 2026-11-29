package junsik.reservation.config;

import jakarta.servlet.DispatcherType;

import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.boot.web.servlet.ServletListenerRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.Ordered;

import junsik.reservation.global.observability.CorrelationFilter;

@Configuration(proxyBeanMethods = false)
class RequestLoggingConfig {
	@Bean FilterRegistrationBean<CorrelationFilter> correlationBoundary() {
		var registration = new FilterRegistrationBean<>(new CorrelationFilter());
		registration.setOrder(Ordered.HIGHEST_PRECEDENCE);
		registration.setDispatcherTypes(DispatcherType.REQUEST, DispatcherType.ERROR, DispatcherType.ASYNC);
		registration.setAsyncSupported(true);
		return registration;
	}
	@Bean ServletListenerRegistrationBean<CorrelationFilter> correlationCompletion() {
		return new ServletListenerRegistrationBean<>(new CorrelationFilter());
	}
}
