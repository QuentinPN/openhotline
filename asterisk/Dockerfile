FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends asterisk asterisk-modules asterisk-core-sounds-fr-gsm asterisk-moh-opsound-wav gettext-base ca-certificates \
 && rm -rf /var/lib/apt/lists/*

COPY config/ /opt/openhotline/config/
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

EXPOSE 5060/udp 8088/tcp 10000-10099/udp
ENTRYPOINT ["/entrypoint.sh"]
