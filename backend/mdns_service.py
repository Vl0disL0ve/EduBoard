import re
import socket
from zeroconf import ServiceInfo, Zeroconf


class MDNSAdvertiser:
    """
    Отвечает за вещание (анонсирование) локального сервера в сети по протоколу mDNS.
    Позволяет участникам заходить на доску по имени eduboard.local вместо запоминания IP.
    """

    def __init__(self, port: int = 8000, prefix: str = ""):
        self.port = port
        self.prefix = self._sanitize(prefix)
        self.zeroconf: Zeroconf | None = None
        self.info: ServiceInfo | None = None

    @staticmethod
    def _sanitize(name: str) -> str:
        # По стандарту RFC 1035 / mDNS в имени хоста допустимы только латиница, цифры и дефис
        return re.sub(r"[^a-zA-Z0-9-]", "", (name or "").strip().lower())[:32]

    def get_hostname(self) -> str:
        return f"{self.prefix}_eduboard.local" if self.prefix else "eduboard.local"

    def get_url(self) -> str:
        return f"http://{self.get_hostname()}:{self.port}"

    def get_local_ips(self) -> list[str]:
        """Собирает все IP-адреса текущей машины (включая локальную сеть, Radmin VPN и ZeroTier)."""
        ips = {"127.0.0.1", "::1", "localhost"}

        # 1. Получаем адреса всех сетевых адаптеров системы
        try:
            ips.update(socket.gethostbyname_ex(socket.gethostname())[2])
        except OSError:
            pass

        # 2. Определяем основной исходящий локальный IP без реальной отправки пакетов (работает и без интернета)
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
                s.connect(("10.255.255.255", 1))
                ips.add(s.getsockname()[0])
        except OSError:
            pass

        return list(ips)

    def start(self, prefix: str | None = None):
        """Регистрирует (или перезапускает с новым поддоменом) mDNS-сервис в подсети."""
        if prefix is not None:
            self.prefix = self._sanitize(prefix)

        # Останавливаем предыдущий анонс перед повторной регистрацией
        self.stop()

        try:
            self.zeroconf = Zeroconf()

            # Оставляем только внешние IPv4-адреса, чтобы другие устройства в сети могли разрешить домен
            ex = [ip for ip in self.get_local_ips() if not ip.startswith("127.") and ":" not in ip and ip != "localhost"]
            addr = [socket.inet_aton(ip) for ip in ex] or [socket.inet_aton("127.0.0.1")]
            h = self.get_hostname()

            self.info = ServiceInfo(
                type_="_http._tcp.local.",
                name=f"EduBoard ({h})._http._tcp.local.",
                addresses=addr,
                port=self.port,
                properties={"path": "/", "app": "EduBoard"},
                server=f"{h}.",
            )
            self.zeroconf.register_service(self.info)
            print(f"[mDNS] Активен домен: {self.get_url()}")
        except Exception as err:
            print(f"[mDNS] Не удалось запустить вещание: {err}")

    def stop(self):
        """Корректно снимает регистрацию mDNS-сервиса при смене домена или закрытии сервера."""
        if not self.zeroconf:
            return
        try:
            if self.info:
                self.zeroconf.unregister_service(self.info)
            self.zeroconf.close()
        except Exception:
            pass
        finally:
            self.zeroconf = None
            self.info = None
