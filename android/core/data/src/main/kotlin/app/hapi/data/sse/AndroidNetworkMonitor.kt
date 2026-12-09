package app.hapi.data.sse

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import java.io.Closeable

/** One monitor per active hub; no internet-validation or metering gate. */
class AndroidNetworkMonitor(context: Context, private val onRoute: (NetworkRoute) -> Unit) : Closeable {
    private val manager: ConnectivityManager? = runCatching {
        context.getSystemService(ConnectivityManager::class.java)
    }.getOrNull()
    @Volatile private var current: Network? = null
    @Volatile private var registered = false

    private fun isWifiNetwork(network: Network?): Boolean {
        val cm = manager ?: return false
        val caps = network?.let { runCatching { cm.getNetworkCapabilities(it) }.getOrNull() }
        return caps?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true ||
            caps?.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) == true
    }

    private fun publish(
        network: Network?,
        properties: LinkProperties? = network?.let { n -> manager?.let { cm -> runCatching { cm.getLinkProperties(n) }.getOrNull() } },
    ) {
        onRoute(NetworkRoute(
            networkId = network?.networkHandle,
            interfaceName = properties?.interfaceName,
            routes = properties?.routes?.map { it.toString() }?.toSet().orEmpty(),
            addresses = properties?.linkAddresses?.map { it.toString() }?.toSet().orEmpty(),
            isWifi = isWifiNetwork(network),
        ))
    }

    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            current = network
        }

        override fun onLinkPropertiesChanged(network: Network, properties: LinkProperties) {
            if (network == current) publish(network, properties)
        }

        override fun onLost(network: Network) {
            if (network == current) {
                current = null
                publish(null)
            }
        }
    }

    fun start() {
        val cm = manager ?: return
        if (registered) return
        current = runCatching { cm.activeNetwork }.getOrNull()
        runCatching { publish(current) }
        runCatching {
            cm.registerDefaultNetworkCallback(callback)
            registered = true
        }
    }

    override fun close() {
        if (!registered) return
        registered = false
        runCatching { manager?.unregisterNetworkCallback(callback) }
    }
}
