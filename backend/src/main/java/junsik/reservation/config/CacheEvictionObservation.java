package junsik.reservation.config;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.util.function.Consumer;

import org.springframework.dao.DataAccessException;
import org.springframework.data.redis.connection.ReactiveKeyCommands;
import org.springframework.data.redis.connection.ReactiveRedisClusterConnection;
import org.springframework.data.redis.connection.ReactiveRedisConnection;
import org.springframework.data.redis.connection.ReactiveRedisConnectionFactory;
import org.springframework.data.redis.connection.ReactiveStringCommands;
import org.springframework.data.redis.connection.RedisClusterConnection;
import org.springframework.data.redis.connection.RedisConnection;
import org.springframework.data.redis.connection.RedisConnectionFactory;
import org.springframework.data.redis.connection.RedisSentinelConnection;

import reactor.core.publisher.Mono;

/**
 * Spring Data Redis 4.0.6 calls evict asynchronously but does not expose its future.
 * Observe only the Redis connection acquired by a scoped eviction; the writer still
 * handles locking, UNLINK, cleanup and scheduling itself.
 */
final class CacheEvictionObservation implements RedisConnectionFactory, ReactiveRedisConnectionFactory {

	private static final ThreadLocal<Consumer<Throwable>> IN_FLIGHT = new ThreadLocal<>();
	private final RedisConnectionFactory delegate;
	private final ReactiveRedisConnectionFactory reactive;

	CacheEvictionObservation(RedisConnectionFactory delegate, ReactiveRedisConnectionFactory reactive) {
		this.delegate = delegate;
		this.reactive = reactive;
	}

	static void observe(Runnable eviction, Consumer<Throwable> failure) {
		Consumer<Throwable> previous = IN_FLIGHT.get();
		IN_FLIGHT.set(failure);
		try {
			eviction.run();
		} finally {
			if (previous == null) IN_FLIGHT.remove();
			else IN_FLIGHT.set(previous);
		}
	}

	@Override
	public ReactiveRedisConnection getReactiveConnection() {
		Consumer<Throwable> failure = IN_FLIGHT.get();
		if (failure == null) return reactive.getReactiveConnection();
		try {
			return observeInterface(ReactiveRedisConnection.class, reactive.getReactiveConnection(), failure);
		} catch (RuntimeException error) {
			failure.accept(error);
			throw error;
		}
	}

	private <T> T observeInterface(Class<T> type, T target, Consumer<Throwable> failure) {
		return type.cast(Proxy.newProxyInstance(type.getClassLoader(), new Class<?>[] {type}, (self, method, args) -> {
			try {
				Object result = method.invoke(target, args);
				return switch (result) {
					case ReactiveKeyCommands keys -> observeInterface(ReactiveKeyCommands.class, keys, failure);
					case ReactiveStringCommands strings -> observeInterface(ReactiveStringCommands.class, strings, failure);
					case Mono<?> publisher -> publisher.doOnError(failure);
					case null, default -> result;
				};
			} catch (InvocationTargetException wrapped) {
				Throwable original = wrapped.getTargetException();
				failure.accept(original);
				throw original;
			}
		}));
	}

	@Override
	public RedisConnection getConnection() { return delegate.getConnection(); }

	@Override
	public RedisClusterConnection getClusterConnection() { return delegate.getClusterConnection(); }

	@Override
	public RedisSentinelConnection getSentinelConnection() { return delegate.getSentinelConnection(); }

	@Override
	public boolean getConvertPipelineAndTxResults() { return delegate.getConvertPipelineAndTxResults(); }

	@Override
	public ReactiveRedisClusterConnection getReactiveClusterConnection() { return reactive.getReactiveClusterConnection(); }

	@Override
	public DataAccessException translateExceptionIfPossible(RuntimeException exception) {
		return delegate.translateExceptionIfPossible(exception);
	}
}
